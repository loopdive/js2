// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8896) What an exported function of a program answers: compiled, and in the JS engine that runs the tests. */
import { posix } from "node:path";
import { compileFunction, createContext, runInNewContext } from "node:vm";
import ts from "typescript";
import { expect, it } from "vitest";
import {
  type CompileOptions,
  type CompileResult,
  compile,
  compileMulti,
  wrapCompiledExports,
} from "../../src/index.js";
import { buildCompiledImports } from "../../src/runtime.js";

type Exports = Record<string, (...args: readonly unknown[]) => unknown>;
/** One program: its text, or its files by path with the entry first. */
type Program = string | Readonly<Record<string, string>>;
/** Exported functions, each with the arguments it is called with; a list where one is called more than once. */
type Calls = Readonly<Record<string, readonly unknown[]>> | readonly (readonly [name: string, ...args: unknown[]])[];

/** Milliseconds for one program: a compile alone takes seconds on a busy machine. */
const LIMIT = 120_000;

const transpiled = (source: string): string =>
  ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ESNext, esModuleInterop: true },
  }).outputText;

/** Without `./` and the extension, so that an import finds its file. */
const moduleName = (path: string): string => posix.normalize(path).replace(/\.[mc]?[jt]sx?$/, "");

/** The exports of the TypeScript module `program` in the JS engine, in a realm of its own. */
export function exportsInNode(program: Program): Exports {
  const files = typeof program === "string" ? { entry: program } : program;
  const sources = new Map(Object.entries(files).map(([path, source]) => [moduleName(path), source]));
  const parsingContext = createContext({ setTimeout });
  const loaded = new Map<string, { exports: Exports }>();
  const load = (name: string): Exports => {
    const known = loaded.get(name);
    if (known) return known.exports;
    const module = { exports: {} as Exports };
    loaded.set(name, module);
    const require = (path: string) => load(moduleName(posix.join(posix.dirname(name), path)));
    const run = compileFunction(transpiled(sources.get(name)!), ["exports", "module", "require"], { parsingContext });
    run(module.exports, module, require);
    return module.exports;
  };
  return load(sources.keys().next().value!);
}

/** What the compiled program asks of its embedder: a clock, if it reads the time. */
const importsOf = (result: CompileResult): WebAssembly.Imports =>
  result.imports.some(({ name }) => name === "__date_now")
    ? (buildCompiledImports(result, { dateNow: Date.now }) as WebAssembly.Imports)
    : (result.importObject ?? {});

/** The exports of the compiled program, which take and give JS values. */
export async function compiledExports(program: Program, options: CompileOptions = {}): Promise<Exports> {
  const result =
    typeof program === "string"
      ? await compile(program, options)
      : await compileMulti({ ...program }, Object.keys(program)[0]!, options);
  return exportsOf(result);
}

/** {@link compiledExports} of a program that was compiled elsewhere, in a process of its own (`compileApart`). */
export async function exportsOf(result: CompileResult): Promise<Exports> {
  expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
  const imports = importsOf(result);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, imports);
  (imports as { __setInstance?: (instance: WebAssembly.Instance) => void }).__setInstance?.(instance);
  return wrapCompiledExports(result, instance) as Exports;
}

const callsOf = (calls: Calls): readonly (readonly [string, ...unknown[]])[] =>
  Array.isArray(calls) ? calls : Object.entries(calls).map(([name, args]) => [name, ...args]);

/** What each of `calls` answers, one after the other: a boolean as 0 or 1, and the name of an error that it throws. */
async function answersOf(exports: Exports, calls: Calls): Promise<readonly (readonly [string, unknown])[]> {
  const answers: (readonly [string, unknown])[] = [];
  for (const [name, ...args] of callsOf(calls)) {
    // The call of an export that is not there is a TypeError too.
    expect(exports[name], name).toBeTypeOf("function");
    let answer: unknown;
    try {
      answer = await exports[name]!(...args);
    } catch (error) {
      answer = { throws: (error as Error)?.name ?? error };
    }
    answers.push([name, typeof answer === "boolean" ? Number(answer) : answer]);
  }
  return answers;
}

/** The compiled program answers each of `calls` as it does in the JS engine. */
export async function expectAnswersAsNode(program: Program, calls: Calls, options?: CompileOptions): Promise<void> {
  const inNode = await answersOf(exportsInNode(program), structuredClone(calls));
  expect(await answersOf(await compiledExports(program, options), calls)).toEqual(inNode);
}

/** The compiled `name(...args)` answers what it does in the JS engine. */
export async function expectAnswerAsNode(
  program: Program,
  name: string,
  args: readonly unknown[] = [],
  options?: CompileOptions,
): Promise<void> {
  await expectAnswersAsNode(program, { [name]: args }, options);
}

/** One test for each of `programs`: its title, its source and what to call. Type errors do not matter, as in Node. */
export function itAnswersAsNode(programs: readonly (readonly [title: string, program: Program, calls: Calls])[]): void {
  const options = { skipSemanticDiagnostics: true };
  it.each(programs)("%s", (_title, program, calls) => expectAnswersAsNode(program, calls, options), LIMIT);
}

/** The script `source` (sloppy, no exports) runs to its end. It throws what goes wrong. */
export async function expectScriptCompletes(source: string): Promise<void> {
  runInNewContext(source, {});
  await expectCompiledCompletes(source);
}

/** The same without a look at the JS engine, for the few scripts that it gets wrong. */
export async function expectCompiledCompletes(source: string): Promise<void> {
  const result = await compile(source, { fileName: "script.js" });
  expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
  await WebAssembly.instantiate(result.binary as BufferSource, importsOf(result));
}

/** One test for each of `scripts`, which run after `prelude`. */
export function itCompletesAsNode(scripts: Readonly<Record<string, string>>, prelude = ""): void {
  it.each(Object.entries(scripts))("%s", (_title, source) => expectScriptCompletes(prelude + source), LIMIT);
}

/** What the test262 harness calls `assert`, for scripts taken from there. */
export const TEST262_ASSERT = `function Test262Error(message) { this.message = message || ""; }
function assert(value, message) { if (value !== true) throw new Test262Error(message); }
assert.sameValue = function (actual, expected, message) { if (!Object.is(actual, expected)) throw new Test262Error(message); };
assert.notSameValue = function (actual, unexpected, message) { if (Object.is(actual, unexpected)) throw new Test262Error(message); };
assert.throws = function (type, run, message) {
  try { run(); } catch (error) { if (error.constructor === type) return; }
  throw new Test262Error(message || "throws no " + type.name);
};
assert.compareArray = function (actual, expected) {
  if (actual.length !== expected.length) throw new Test262Error("length");
  for (var i = 0; i < expected.length; i++) assert.sameValue(actual[i], expected[i]);
};
`;
