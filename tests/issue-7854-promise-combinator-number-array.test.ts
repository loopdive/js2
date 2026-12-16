// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7854: a Promise combinator over a `number[]` outside R3-2's observable arm has no native lowering. It used to fall
// through to the retired `env.Promise_*` host import: gc and standalone failed with the #6979 retired-import error,
// standalone first warning of a #2961 leak. On wasi the strict gate dropped the import, so a `.call` or subclass
// receiver compiled to a binary that misbehaved at run time. It is now refused by name, on every target.

import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

const TARGETS = ["standalone", "wasi", "gc"] as const;
const METHODS = ["all", "race", "allSettled", "any"] as const;

async function compileFor(source: string, target: (typeof TARGETS)[number]) {
  return compile(source, { fileName: "issue-7854.ts", target });
}

function expectNamedRefusal(result: Awaited<ReturnType<typeof compileFor>>, method: string): void {
  expect(result.success).toBe(false);
  expect(result.errors.map((error) => error.message)).toContainEqual(
    expect.stringContaining(`Promise.${method} over a number[] has no native lowering yet`),
  );
  expect(result.errors.some((error) => /Promise_|#6979|#2961/.test(error.message))).toBe(false);
}

describe("#7854 Promise combinators over number[]", () => {
  for (const target of TARGETS)
    it.each(METHODS)(`refuses Promise.%s over a number[] by name on ${target}`, async (method) => {
      const result = await compileFor(
        `export async function f(values: number[]): Promise<number> { await Promise.${method}(values); return 1; }`,
        target,
      );
      expectNamedRefusal(result, method);
    });

  for (const target of TARGETS)
    it.each([
      [
        "an explicit .call receiver",
        "export async function f(values: number[]): Promise<number> { await Promise.all.call(Promise, values); return 1; }",
      ],
      [
        "a subclass receiver",
        "class P<T> extends Promise<T> {}\nexport async function f(values: number[]): Promise<number> { await P.all(values); return 1; }",
      ],
    ])(`refuses Promise.all over a number[] through %s on ${target}`, async (_label, source) => {
      expectNamedRefusal(await compileFor(source, target), "all");
    });

  for (const target of TARGETS)
    it.each([
      [
        "Promise<number>[]",
        "export async function f(values: Promise<number>[]): Promise<number> { const r = await Promise.all(values); return r[0]; }",
      ],
      ["array literal", "export function f(): number { Promise.all([1, 2]); return 1; }"],
      // R3-2's observable arm (a syntactic `Promise.resolve` write) still boxes a number[] natively.
      [
        "observable number[]",
        "const original = Promise.resolve;\nexport function f(values: number[]): number { (Promise as any).resolve = original; Promise.all(values); return 1; }",
      ],
    ])(`keeps the %s argument compiling on ${target}`, async (_label, source) => {
      const result = await compileFor(source, target);
      expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
      expect((result.imports ?? []).map((entry) => entry.name).filter((name) => name.startsWith("Promise_"))).toEqual(
        [],
      );
    });
});
