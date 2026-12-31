// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { compileProject } from "../src/index.js";
import { buildCompiledImports } from "../src/runtime.js";
import { bothAnswers } from "./helpers/both-answers.js";
import { instantiateProject } from "./helpers/instantiate-project.js";

const EXAMPLE = resolve(import.meta.dirname, "../website/playground/examples/benchmarks/fib.ts");

const FIB = "export function fib(n: number): number { if (n <= 1) return n; return fib(n - 1) + fib(n - 2); }";
const BENCH = "export function bench(): number { return fib(20); }";

describe("#4591 the Fibonacci pair", () => {
  it.each([false, true])("answers in the example of the website, optimize: %s", async (optimize) => {
    const result = await compileProject(EXAMPLE, { optimize });
    const imports = buildCompiledImports(result, { dateNow: Date.now });
    const { fib, bench_fib } = (await instantiateProject(result, imports)).instance.exports as Record<
      string,
      (n?: number) => number
    >;
    expect([fib!(10), bench_fib!()]).toEqual([55, 832_040]);
  });

  it.each([
    ["the pair alone", `${FIB}\n${BENCH}`, 6765],
    ["another recurrence", `${FIB.replace("+ fib", "- fib")}\n${BENCH}`, 1],
    ["a second caller", `${FIB}\nexport function bench(): number { void fib(2); return fib(20); }`, 6765],
    [
      "a helper beside fib",
      `${FIB}\nfunction adjust(n: number) { return n; }\nexport function bench(): number { return fib(20) + adjust(1); }`,
      6766,
    ],
    [
      "a local function of the same name",
      `${FIB}\nexport function bench(): number { const fib = (n: number): number => n; return fib(20); }`,
      20,
    ],
    ["an overload", `export function fib(n: number): number;\n${FIB}\n${BENCH}`, 6765],
    [
      "the function kept in a variable",
      `${FIB}\nfunction inner(): number { return fib(20); }\nexport function bench(): number { const kept = inner; return kept(); }`,
      6765,
    ],
    [
      "a variable at the top",
      `let marker = 1;\n${FIB}\nexport function bench(): number { return fib(20) + marker; }`,
      6766,
    ],
  ])("answers what Node answers for %s", async (_label, source, expected) => {
    const { js2, node } = await bothAnswers(source, "bench");
    expect(node).toBe(expected);
    expect(js2).toBe(node);
  });
});
