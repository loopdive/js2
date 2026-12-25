// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8569) Probes of a program of several ES modules on the strict Prepared entry against Node: `entry.mjs` computes a
// string `out`, Node runs the same files for the answer, and the Prepared program asserts it, once with Node's answer
// (must return) and once with a wrong one (must throw).
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect } from "vitest";
import {
  requiredPreparedAbortBodies,
  requiredPreparedEmission,
  type Test262CompileOptions,
} from "../../src/test262/test262-prepared-entry.js";
import { captureNativeStdout } from "../../scripts/test262-native-drain.mjs";
import { instantiatePreparedArtifact } from "../../src/test262/test262-prepared-runtime.js";
import { typedModuleName, typedModuleSource } from "../../src/shared/contracts/typed-module.js";
import { ts } from "../../src/ts-api.js";
import { compileAfterRpc, compileMultiAfterRpc } from "./prepared-compile-after-rpc.js";
import { runnerOptions } from "./prepared-node-agreement.js";

const ENTRY = "entry.mjs";

/** The modules of a program by file name; `entry.mjs` is the entry. */
export type ModuleFiles = Readonly<Record<string, string>> & { readonly [ENTRY]: string };

const options = (entry: string): Test262CompileOptions => ({
  ...runnerOptions(),
  fileName: entry,
  scriptGoal: false,
  inferModuleStrictArguments: true,
  // A plain `.js` name leaves the goal to the text, as a caller that does not know it does.
  moduleGoal: !entry.endsWith(".js"),
});

const withEntryTail = (files: ModuleFiles, tail: string): ModuleFiles => ({
  ...files,
  [ENTRY]: `${files[ENTRY]}\n${tail}`,
});

/** (#9014) `files` as a loader supplies them: a `.json` file is the module it is as JSON. */
const supplied = (files: Readonly<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(files).map(([name, text]) =>
      name.endsWith(".json") ? [typedModuleName(name, "json"), typedModuleSource(name, text, "json")] : [name, text],
    ),
  );

const compileModules = (files: Readonly<Record<string, string>>, entry: string = ENTRY) =>
  compileMultiAfterRpc(supplied(files), entry, options(entry));

/**
 * Node's run of the program with `tail` added to its entry, in a process of its own; for TypeScript modules, of what
 * tsc emits by default.
 */
function runInNode(
  files: Readonly<Record<string, string>>,
  entry: string = ENTRY,
  tail = "",
): SpawnSyncReturns<string> {
  const directory = mkdtempSync(join(tmpdir(), "prepared-modules-"));
  try {
    const path = (file: string) => join(directory, file);
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(path(file)), { recursive: true });
      writeFileSync(path(file), text);
    }
    writeFileSync(path("package.json"), `{ "type": "module" }`);
    if (entry.endsWith(".ts")) emitTypeScript(Object.keys(files).map(path));
    const program = path(entry.replace(/\.ts$/, ".js"));
    appendFileSync(program, tail);
    return spawnSync(process.execPath, [program], { encoding: "utf8" });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Emit each file beside itself. */
function emitTypeScript(files: readonly string[]): void {
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    rewriteRelativeImportExtensions: true,
    noLib: true,
  };
  ts.createProgram(files, options).emit();
}

/** Node's `out` for the program. */
function nodeModulesOut(files: Readonly<Record<string, string>>, entry?: string): string {
  const node = runInNode(files, entry, "\nprocess.stdout.write(String(out));");
  expect(node.status, node.stderr).toBe(0);
  return node.stdout;
}

const instance = async (files: Readonly<Record<string, string>>, entry?: string) =>
  instanceOf(await compileModules(files, entry));

/** The compiled program's instance, before its initializer ran, and whether that returns or throws. */
function instanceOf(result: Awaited<ReturnType<typeof compileModules>>, abortBodies: readonly string[] = []) {
  expect(result.errors.filter((error) => error.severity !== "warning").map((error) => error.message)).toEqual([]);
  expect(requiredPreparedEmission(result)).toBeDefined();
  expect(requiredPreparedAbortBodies(result).map(({ name }) => name)).toEqual(abortBodies);
  const module = new WebAssembly.Module(result.binary as BufferSource);
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  const { exports } = instantiatePreparedArtifact(result).instance;
  const run = (): boolean => {
    try {
      (exports.__module_init as () => void)();
      return true;
    } catch (error) {
      expect((error as object).constructor.name).toBe("Exception");
      return false;
    }
  };
  return { exports, run };
}

const returns = async (files: Readonly<Record<string, string>>, entry?: string): Promise<boolean> =>
  (await instance(files, entry)).run();

/**
 * The evaluation of `files`, whose modules print through `console.log`, fails in Node and on the Prepared path, which
 * print the same lines before it: those of the jobs the modules enqueued among them. `entry` names the entry otherwise
 * for the compiler.
 */
export async function modulesFailAsInNode(files: ModuleFiles, entry: string = ENTRY): Promise<void> {
  await modulesPrintAsNode(files, entry, false);
}

/** As {@link modulesFailAsInNode}, of an evaluation that `ends` normally: what runs twice prints twice. */
export async function modulesPrintAsNode(files: ModuleFiles, entry: string = ENTRY, ends = true): Promise<void> {
  const node = runInNode(files);
  expect(node.status === 0, node.stderr).toBe(ends);
  const { [ENTRY]: text, ...others } = files;
  printsAs(node, await instance({ ...others, [entry]: text }, entry), ends);
}

/** (#9323) The modules print `lines`, for what Node does not have. `abortBodies`: the functions that abort when called. */
export async function modulesPrint(
  files: ModuleFiles,
  lines: readonly string[],
  abortBodies: readonly string[] = [],
): Promise<void> {
  printsAs({ stdout: `${lines.join("\n")}\n` }, instanceOf(await compileModules(files), abortBodies), true);
}

function printsAs(
  node: Pick<SpawnSyncReturns<string>, "stdout">,
  { exports, run }: ReturnType<typeof instanceOf>,
  ends: boolean,
) {
  expect(run()).toBe(ends);
  const lines: string[] = [];
  captureNativeStdout(exports, (line: string) => lines.push(line));
  expect(`${lines.join("\n")}\n`).toBe(node.stdout);
}

/**
 * (#9132) As {@link modulesPrintAsNode}, compiled as a package graph is: each file's own syntax decides its goal, and
 * the texts of literal dynamic code join the program.
 */
export async function packagePrintsAsNode(files: ModuleFiles): Promise<void> {
  const node = runInNode(files);
  expect(node.status, node.stderr).toBe(0);
  const { inferModuleStrictArguments: _goal, ...packageOptions } = runnerOptions();
  const result = await compileMultiAfterRpc({ ...files }, ENTRY, {
    ...packageOptions,
    fileName: ENTRY,
    scriptGoal: false,
  });
  printsAs(node, instanceOf(result), true);
}

/** (#8894) The sloppy Script `entry` prints what Node prints for it, where only its `import()` calls load `modules`. */
export async function scriptPrintsAsNode(entry: string, modules: Readonly<Record<string, string>>): Promise<void> {
  const script = "entry.cjs";
  const node = runInNode({ ...modules, [script]: entry }, script);
  expect(node.status, node.stderr).toBe(0);
  await scriptPrints(entry, supplied(modules), node.stdout);
}

/** (#9203) As {@link scriptPrintsAsNode}, where Node cannot say what: the Script `fileName` prints `stdout`. */
export async function scriptPrints(
  entry: string,
  importableModules: Record<string, string>,
  stdout: string,
  fileName = "entry.js",
): Promise<void> {
  const result = await compileAfterRpc(entry, { ...runnerOptions(), fileName, importableModules });
  printsAs({ stdout }, instanceOf(result), true);
}

/** The program's `out` equals Node's, and a program asserting a wrong `out` throws. */
export const modulesAgreeWithNode = (files: ModuleFiles): Promise<void> => modulesAnswer(files, nodeModulesOut(files));

/** As {@link modulesAgreeWithNode}, for a program Node cannot run: its `out` is `answer`. */
export async function modulesAnswer(files: ModuleFiles, answer: string): Promise<void> {
  const asserting = (out: string) => withEntryTail(files, `if (out !== ${JSON.stringify(out)}) throw 1;`);
  expect(await returns(asserting(answer)), answer).toBe(true);
  expect(await returns(asserting(`${answer}!`))).toBe(false);
}

/**
 * The program of TypeScript modules around `entry.ts` compiles, and its `out` is `answer`, as Node's is for what tsc
 * emits. Node cannot run the files themselves: it strips types without knowing that an imported name is one.
 */
export async function typedModulesAnswer(files: Readonly<Record<string, string>>, answer: string): Promise<void> {
  expect(nodeModulesOut(files, "entry.ts")).toBe(answer);
  const { ["entry.ts"]: entry, ...others } = files;
  const asserting = `${entry}\nif (out !== ${JSON.stringify(answer)}) throw 1;`;
  expect(await returns({ ...others, "entry.ts": asserting }, "entry.ts")).toBe(true);
}

/** The error diagnostics of the program, which must not compile: the names the path refuses it by, each after its file. */
export async function modulesRefusal(files: Readonly<Record<string, string>>, entry?: string): Promise<string> {
  const result = await compileModules(files, entry);
  expect(result.success).toBe(false);
  return result.errors
    .filter((error) => error.severity !== "warning")
    .map((error) => `${error.file}: ${error.message}`)
    .join("\n");
}
