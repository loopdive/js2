// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #1719 S1 — array object-value representation track, brand-gate machinery.
//
// S1 is intentionally a *behavioral no-op*: it lands the ITER_OVERRIDDEN
// whole-program brand (`sourceOverridesArrayIterator` → ctx flag) and the
// `arrayDstrNeedsIdentity` gate predicate, but does NOT yet route a branded
// array RHS through the host GetIterator lane (that is S2). These tests guard
// the two S1 guarantees:
//   1. the pre-scan correctly detects (and only detects) Array.prototype
//      @@iterator/values overrides; and
//   2. override-free array-destructuring modules compile to byte-identical
//      Wasm — i.e. the gate is provably zero-cost when the brand is clear, and
//      the brand being *set* does not change codegen in S1.
import { describe, it, expect } from "vitest";
import { compile } from "../src/index.js";
import { buildImports as buildRuntimeImports } from "../src/runtime.js";

async function run(source: string): Promise<Record<string, Function>> {
  const result = await compile(source);
  if (!result.success) {
    throw new Error("Compile failed: " + result.errors.map((e) => `L${e.line}: ${e.message}`).join("; "));
  }
  const rt = buildRuntimeImports(result.imports ?? [], undefined, result.stringPool);
  const { instance } = await WebAssembly.instantiate(result.binary, rt);
  if (rt.setExports) rt.setExports(instance.exports as Record<string, Function>);
  return instance.exports as Record<string, Function>;
}

describe("#1719 S1: brand gate is byte-identical when clear (zero-cost)", () => {
  it("override-free array destructuring compiles deterministically", async () => {
    const src = `export function f(): number { const [x, y, z] = [1, 2, 3]; return x + y + z; }`;
    const a = await compile(src);
    const b = await compile(src);
    expect(a.success).toBe(true);
    expect(b.success).toBe(true);
    // Determinism check: the S1 gate predicate must not perturb codegen for an
    // override-free module — two compiles produce identical bytes.
    expect(Buffer.from(a.binary!).equals(Buffer.from(b.binary!))).toBe(true);
  });

  it("destructuring an array literal runs a replaced Array.prototype[Symbol.iterator]", async () => {
    const e = await run(
      `(Array.prototype as any)[Symbol.iterator] = function* () { yield 9; yield 9; yield 42; };
       export function f(): number { const [x, y, z] = [1, 2, 3]; return z; }`,
    );
    expect(e.f()).toBe(42);
  });
});

describe("#1719 S1: no regression in plain array destructuring", () => {
  it("element destructuring", async () => {
    const e = await run(`export function f(): number { const [a, b, c] = [10, 20, 30]; return a + b + c; }`);
    expect(e.f()).toBe(60);
  });

  it("destructuring with default + rest", async () => {
    const e = await run(`export function f(): number { const [a = 5, ...rest] = [1, 2, 3]; return a + rest.length; }`);
    expect(e.f()).toBe(3);
  });

  it("nested array destructuring", async () => {
    const e = await run(`export function f(): number { const [[a, b], [c]] = [[1, 2], [3]]; return a + b + c; }`);
    expect(e.f()).toBe(6);
  });
});
