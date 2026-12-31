// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import ts from "typescript";
import { vi } from "vitest";
import { type CompileOptions, compile, compileMulti } from "../../src/index.js";
import { wrapCompiledExports } from "../../src/runtime.js";
import { instantiateProject } from "./instantiate-project.js";
import { yieldToRpc } from "./yield-to-rpc.js";

type Exports = Record<string, (...args: unknown[]) => unknown>;

/** The exports of a TypeScript module that Node itself runs; `files` are the modules it may import. */
export function nodeExports(source: string, files: Readonly<Record<string, string>> = {}): Exports {
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const module = { exports: {} as Exports };
  const load = (path: string) => nodeExports(files[path]!, files);
  new Function("module", "exports", "require", outputText)(module, module.exports, load);
  return module.exports;
}

/** The exports of the module that js2 makes of `source`, with values passed as `wrapCompiledExports` does. */
export async function js2Exports(source: string, options?: CompileOptions): Promise<Exports> {
  await yieldToRpc();
  const result = await compile(source, options);
  const { instance } = await instantiateProject(result);
  return wrapCompiledExports(result, instance);
}

/** A module hands some booleans over as 0 or 1. */
const comparable = (value: unknown) => (typeof value === "boolean" ? Number(value) : value);

/** What the export `name` answers for `args` in js2 and in Node, a boolean as 0 or 1. */
export async function bothAnswers(
  source: string,
  name: string,
  args: readonly unknown[] = [],
  options?: CompileOptions,
) {
  const js2 = (await js2Exports(source, options))[name]!(...args);
  const node = nodeExports(source)[name]!(...args);
  return { js2: comparable(js2), node: comparable(node) };
}

/** The lines that a script prints. A module of the same text would be strict. */
export async function printedLines(source: string): Promise<string[]> {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    await js2Exports(source, { fileName: "script.js" });
    // Lines that belong together may arrive in one call.
    return log.mock.calls.flat().join("\n").split("\n");
  } finally {
    log.mockRestore();
  }
}

/** What every export answers for `args` in js2 and in Node: `!` and the error's name for a throw, 0 or 1 for a boolean. */
function everyAnswer(js2: Exports, node: Exports, args: readonly unknown[] = []) {
  const answers = (exports: Exports) =>
    Object.fromEntries(
      Object.keys(node).map((name) => {
        if (typeof exports[name] !== "function") return [name, "no function"];
        try {
          return [name, comparable(exports[name]!(...args))];
        } catch (error) {
          return [name, `!${(error as Error)?.name}`];
        }
      }),
    );
  return { js2: answers(js2), node: answers(node) };
}

/** {@link everyAnswer} of a module. */
export async function allAnswersWith(options: CompileOptions | undefined, source: string, ...args: readonly unknown[]) {
  return everyAnswer(await js2Exports(source, options), nodeExports(source), args);
}

/** {@link everyAnswer} of a module that imports `files`, by the names it imports them with. */
export async function allAnswersOfProject(
  source: string,
  files: Readonly<Record<string, string>>,
  options?: CompileOptions,
) {
  const entry = "./every-answer.ts";
  const result = await compileMulti({ ...files, [entry]: source }, entry, options);
  const { instance } = await instantiateProject(result);
  return everyAnswer(wrapCompiledExports(result, instance), nodeExports(source, files));
}

/** {@link allAnswersWith} the default options. */
export const allAnswers = (source: string, ...args: readonly unknown[]) => allAnswersWith(undefined, source, ...args);
