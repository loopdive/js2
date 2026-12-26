// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9870) A program with type errors compiles, and answers what its JavaScript answers. `checkTypes` reports them. */
import { describe, expect, it } from "vitest";
import { compile, compileMulti, type CompileOptions } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";

/** Programs that TypeScript refuses, and what `run` answers in JavaScript. */
const WRONG: readonly (readonly [name: string, answer: unknown, source: string])[] = [
  ["a result", "abc", "export function run(): number { return 'abc'; }"],
  ["a result that is a Boolean", "x", "export function run(): boolean { return 'x'; }"],
  ["a result that is a string", 5, "export function run(): string { return 5; }"],
  ["an argument", "51", "function f(n: number) { return n + 1; } export function run() { return f('5'); }"],
  ["a missing argument", undefined, "const f = (n: number, m: number) => m; export const run = () => f(1);"],
  ["a default", "q", "export function run(a: number = 'q'): number { return a; }"],
  ["a variable", "x", "let a: number = 1; a = 'x'; export function run(): number { return a; }"],
  ["an element", "x", "const a: number[] = ['x']; export function run(): number { return a[0]; }"],
  ["a field", "q", "class C { n: number = 'q'; } export function run(): number { return new C().n; }"],
  ["a missing member", undefined, "export function run(): number { const o = { a: 1 }; return o.b; }"],
  ["a missing return", undefined, "export function run(): number { if (Math.PI > 4) return 1; }"],
  ["a field without a value", undefined, "class C { n: number } export function run() { return new C().n; }"],
];

const MESSAGES = /not assignable|Expected 2 arguments|does not exist|lacks ending return|no initializer/;

/** A program with a module for each source, whose functions it exports as `run0`, `run1` and so on. */
const together = (sources: readonly string[]): Record<string, string> => ({
  ...Object.fromEntries(sources.map((source, index) => [`./p${index}.ts`, source])),
  "./main.ts": sources.map((_, index) => `export { run as run${index} } from "./p${index}.ts";`).join("\n"),
});

async function answers(sources: readonly string[], options: CompileOptions = {}): Promise<unknown[]> {
  const result = await compileMulti(together(sources), "./main.ts", { ir: true, ...options });
  expect(result.errors).toEqual([]);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
  const api = wrapCompiledExports(result, instance) as Record<string, () => unknown>;
  return sources.map((_, index) => api[`run${index}`]!());
}

describe("#9870 type errors", () => {
  it.each(["standalone", "linear"] as const)("do not stop a program: %s", async (target) => {
    const got = await answers(
      WRONG.map(([, , source]) => source),
      { target },
    );
    expect(WRONG.map(([name], index) => [name, got[index]])).toEqual(WRONG.map(([name, answer]) => [name, answer]));
  });

  // No other error of the program says that its types may be wrong.
  it.each(["a missing argument", "a missing member", "a field without a value"])("are seen alone: %s", async (name) => {
    const [, answer, source] = WRONG.find(([each]) => each === name)!;
    expect(await answers([source])).toEqual([answer]);
  });

  it("are reported with checkTypes", async () => {
    const files = together(WRONG.map(([, , source]) => source));
    const { success, errors } = await compileMulti(files, "./main.ts", { ir: true, checkTypes: true });
    expect(success).toBe(false);
    const reported = new Set(errors.filter(({ message }) => MESSAGES.test(message)).map(({ file }) => file));
    expect(reported.size).toBe(WRONG.length);
  });

  it("are no errors of syntax, which always stop the compile", async () => {
    for (const source of ["export function run( { return 1; }", "let a: number = 1; let a: string = 'x';"]) {
      const { success, errors } = await compile(source, { ir: true });
      expect(success).toBe(false);
      expect(errors.length).toBeGreaterThan(0);
    }
  });

  // The second one has an error that says nothing about the type of a value.
  it.each(["", "switch (3 as 3) { case 4: return 1; } "])(
    "leave a correct function a plain export: %s",
    async (body) => {
      const { binary } = await compile(`export function five(): number { ${body}return 5; }`, { ir: true });
      expect(binary.length).toBeLessThan(200);
    },
  );
});
