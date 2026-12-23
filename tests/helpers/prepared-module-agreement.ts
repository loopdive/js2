// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8569) Probes of a program of several ES modules on the strict Prepared entry against Node: `entry.mjs` computes a
// string `out`, Node runs the same files for the answer, and the Prepared program asserts it, once with Node's answer
// (must return) and once with a wrong one (must throw).
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import {
  compileMulti,
  requiredPreparedAbortBodies,
  requiredPreparedEmission,
  type Test262CompileOptions,
} from "../../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../../src/test262/test262-prepared-runtime.js";
import { runnerOptions } from "./prepared-node-agreement.js";

const ENTRY = "entry.mjs";

/** The modules of a program by file name; `entry.mjs` is the entry. */
export type ModuleFiles = Readonly<Record<string, string>> & { readonly [ENTRY]: string };

const options = (entry: string): Test262CompileOptions => ({
  ...runnerOptions(),
  fileName: entry,
  scriptGoal: false,
  inferModuleStrictArguments: true,
});

const withEntryTail = (files: ModuleFiles, tail: string): ModuleFiles => ({
  ...files,
  [ENTRY]: `${files[ENTRY]}\n${tail}`,
});

const compileModules = (files: Readonly<Record<string, string>>, entry: string = ENTRY) =>
  compileMulti({ ...files }, entry, options(entry));

/** Node's `out` for the program, in a process of its own. */
function nodeModulesOut(files: ModuleFiles): string {
  const directory = mkdtempSync(join(tmpdir(), "prepared-modules-"));
  try {
    for (const [file, text] of Object.entries(withEntryTail(files, "process.stdout.write(String(out));")))
      writeFileSync(join(directory, file), text);
    return execFileSync(process.execPath, [join(directory, ENTRY)], { encoding: "utf8" });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function returns(files: Readonly<Record<string, string>>, entry?: string): Promise<boolean> {
  const result = await compileModules(files, entry);
  expect(result.errors.filter((error) => error.severity !== "warning").map((error) => error.message)).toEqual([]);
  expect(requiredPreparedEmission(result)).toBeDefined();
  expect(requiredPreparedAbortBodies(result)).toEqual([]);
  const module = new WebAssembly.Module(result.binary as BufferSource);
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  try {
    (instantiatePreparedArtifact(result).instance.exports.__module_init as () => void)();
    return true;
  } catch (error) {
    expect((error as object).constructor.name).toBe("Exception");
    return false;
  }
}

/** The program's `out` equals Node's, and a program asserting a wrong `out` throws. */
export async function modulesAgreeWithNode(files: ModuleFiles): Promise<void> {
  const expected = nodeModulesOut(files);
  const asserting = (answer: string) => withEntryTail(files, `if (out !== ${JSON.stringify(answer)}) throw 1;`);
  expect(await returns(asserting(expected)), expected).toBe(true);
  expect(await returns(asserting(`${expected}!`))).toBe(false);
}

/**
 * The program of TypeScript modules around `entry.ts` compiles, and its `out` is `answer`. Node cannot be asked: it
 * strips types without knowing that an imported name is one.
 */
export async function typedModulesAnswer(files: Readonly<Record<string, string>>, answer: string): Promise<void> {
  const { ["entry.ts"]: entry, ...others } = files;
  const asserting = `${entry}\nif (out !== ${JSON.stringify(answer)}) throw 1;`;
  expect(await returns({ ...others, "entry.ts": asserting }, "entry.ts")).toBe(true);
}

/** The error diagnostics of the program, which must not compile: the names the path refuses it by, each after its file. */
export async function modulesRefusal(files: ModuleFiles): Promise<string> {
  const result = await compileModules(files);
  expect(result.success).toBe(false);
  return result.errors
    .filter((error) => error.severity !== "warning")
    .map((error) => `${error.file}: ${error.message}`)
    .join("\n");
}
