// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#4222 ES5 residual) A sized Array has a length but no own indexed
// properties. These tests cover the bounded, branded `new Array(n)` carrier;
// ordinary vectors remain dense and unchanged.

import { describe, expect, it } from "vitest";
import { compile, type CompileResult } from "../src/index.js";

async function compileSource(source: string): Promise<CompileResult> {
  const result = await compile(source, { fileName: "es5-array-new-filter-holes.ts" });
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  return result;
}

async function run(source: string): Promise<unknown> {
  const { instance } = await WebAssembly.instantiate((await compileSource(source)).binary);
  return (instance.exports as { test: () => unknown }).test();
}

describe("#4222 — new Array(n) holes are skipped by filter", () => {
  it(`visits explicit undefined but no never-assigned index`, async () => {
    expect(
      await run(
        `let callCount = 0;
          const source = new Array(4);
          source[1] = undefined;
          function callback(_value: unknown): boolean {
            callCount = callCount + 1;
            return false;
          }
          source.filter(callback);
          export function test(): number { return callCount; }`,
      ),
    ).toBe(1);
  });

  it(`keeps a growth gap absent and captures filter length once`, async () => {
    expect(
      await run(
        `const source = new Array(2);
          source[1] = 1;
          function callback(_value: unknown): boolean {
            source[20] = 2;
            return true;
          }
          const result = source.filter(callback);
          export function test(): number { return result.length; }`,
      ),
    ).toBe(1);
  });
});

describe("#4222 — holes inside a function", () => {
  it("runs a filter over a sized Array in a function", async () => {
    const source = `export function test(): void {
      const keep = (): boolean => true;
      const values = new Array(4);
      values[1] = null;
      values.filter(keep);
    }`;
    const result = await compileSource(source);
    const { instance } = await WebAssembly.instantiate(result.binary);
    expect((instance.exports as { test: () => void }).test()).toBeUndefined();
  });
});
