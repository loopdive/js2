// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #2945: `%` is the exact remainder, as `__fmod` computes it. The naive `a - trunc(a/b)*b` drifts, collapses to 0 for
// large quotients and overflows.
import { describe, expect, it } from "vitest";
import { compile, type CompileResult } from "../src/index.js";
import { buildImports } from "../src/runtime.js";

const MOD_SRC = `export function m(a: number, b: number): number { return a % b; }`;

async function instantiate(r: CompileResult): Promise<Record<string, Function>> {
  const imports = buildImports(r.imports, undefined, r.stringPool);
  const { instance } = await WebAssembly.instantiate(r.binary, imports);
  imports.setExports?.(instance.exports as Record<string, Function>);
  return instance.exports as Record<string, Function>;
}

/** JS ground truth via Object.is so -0 and NaN compare correctly. */
const EDGE_CASES: Array<[number, number]> = [
  [7, 3],
  [-7, 2], // sign of dividend: -1
  [7, -2], // sign of dividend: +1
  [7.5, 2],
  [-7.5, 2],
  [5, 0], // NaN
  [-0, 5], // -0
  [0, 5],
  [Infinity, 2], // NaN
  [-Infinity, 2], // NaN
  [2, Infinity], // 2
  [-2, Infinity], // -2
  [NaN, 2],
  [2, NaN],
  [1e308, 1e-308], // large-quotient exactness (naive formula overflows to ±Inf)
  [5.5, 5.5e-10], // ULP-drift trap for the naive formula
];

describe("#2945 IR `%` lowering via __fmod (capability defer → claim)", () => {
  it("IR-compiles with zero post-claim errors and matches JS on every edge case", async () => {
    const r = await compile(MOD_SRC, { fileName: "issue-2945.ts" });
    expect(r.success, r.errors.map((e) => e.message).join("\n")).toBe(true);
    const exp = await instantiate(r);
    const m = exp.m as (a: number, b: number) => number;
    for (const [a, b] of EDGE_CASES) {
      const expected = a % b;
      expect(Object.is(m(a, b), expected), `m(${a}, ${b}) should be ${expected}, got ${m(a, b)}`).toBe(true);
    }
  });
});
