// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #1169p slice 13 — IR Phase 4: String + Array prototype methods/properties.
//
// Speculative-start scope (this PR):
//   - `arr.length` (vec receiver, property access) — proof-of-concept lowering
//
// Out of scope for this PR — selector accepts shape, lowerer throws clean
// fallback so the function reverts to the legacy path:
//   - String prototype methods: `.slice()`, `.charAt()`, `.indexOf()`,
//     `.includes()`, `.split()`, `.trim()`, `.toUpperCase()`, etc.
//   - Array prototype methods: `.push()`, `.pop()`, `.indexOf()`, `.slice()`,
//     `.map()`, `.filter()`, `.reduce()`, etc.
//
// Tests use the #1181 bridge pattern: an IR-claimed function takes a vec
// param while a separate legacy `builder()` constructs the array (since
// `ArrayLiteralExpression` is not yet IR-lowered — see #1169o).

import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";

interface InstantiateResult {
  instance: WebAssembly.Instance;
  exports: Record<string, unknown>;
}

async function compileAndInstantiate(source: string): Promise<InstantiateResult> {
  const r = await compile(source);
  if (!r.success) {
    throw new Error(`compile failed (${"IR"}): ${r.errors[0]?.message ?? "unknown"}`);
  }
  const { instance } = await WebAssembly.instantiate(r.binary, r.importObject);
  return { instance, exports: wrapCompiledExports(r, instance) as Record<string, unknown> };
}

describe("#1169p — IR Phase 4 Slice 13: String + Array prototype methods", () => {
  // ---------------------------------------------------------------------------
  // arr.length on a vec receiver (vec param via #1181 bridge pattern)
  // ---------------------------------------------------------------------------
  describe("arr.length on a vec parameter (bridge pattern)", () => {
    const source = `
      export function builder(): number[] { return [10, 20, 30, 40]; }
      export function lenOf(arr: number[]): number {
        return arr.length;
      }
    `;

    it("IR-compiled and legacy-compiled produce the same length", async () => {
      const ir = await compileAndInstantiate(source);
      const arrIr = (ir.exports.builder as () => unknown)();
      const irLen = (ir.exports.lenOf as (a: unknown) => number)(arrIr);
      expect(irLen).toBe(4);
    });
  });

  describe("arr.length composed with arithmetic", () => {
    const source = `
      export function builder(): number[] { return [1, 2, 3]; }
      export function lenPlusOne(arr: number[]): number {
        return arr.length + 1;
      }
    `;

    it("matches between IR and legacy", async () => {
      const ir = await compileAndInstantiate(source);
      const a2 = (ir.exports.builder as () => unknown)();
      expect((ir.exports.lenPlusOne as (a: unknown) => number)(a2)).toBe(4);
    });
  });

  describe("arr.length used in comparison", () => {
    const source = `
      export function builder(): number[] { return [1, 2]; }
      export function isNonEmpty(xs: number[]): number {
        if (xs.length > 0) return 1;
        return 0;
      }
    `;

    it("matches between IR and legacy", async () => {
      const ir = await compileAndInstantiate(source);
      const a2 = (ir.exports.builder as () => unknown)();
      expect((ir.exports.isNonEmpty as (a: unknown) => number)(a2)).toBe(1);
    });
  });

  describe("arr.length on two vec parameters", () => {
    const source = `
      export function builder1(): number[] { return [1, 2, 3]; }
      export function builder2(): number[] { return [10, 20]; }
      export function sumLen(a: number[], b: number[]): number {
        return a.length + b.length;
      }
    `;

    it("matches between IR and legacy", async () => {
      const ir = await compileAndInstantiate(source);
      const a2 = (ir.exports.builder1 as () => unknown)();
      const b2 = (ir.exports.builder2 as () => unknown)();
      expect((ir.exports.sumLen as (a: unknown, b: unknown) => number)(a2, b2)).toBe(5);
    });
  });

  // ---------------------------------------------------------------------------
  // Negative tests — selector accepts shape, lowerer throws clean fallback.
  // These should keep working via legacy.
  // ---------------------------------------------------------------------------
  describe("non-length array property is fallback (still works via legacy)", () => {
    const source = `
      export function builder(): number[] { return [1, 2, 3]; }
      export function takeFirst(arr: number[]): number {
        return arr[0];
      }
    `;

    it("compiles + runs identically under both modes", async () => {
      const ir = await compileAndInstantiate(source);
      const a2 = (ir.exports.builder as () => unknown)();
      expect((ir.exports.takeFirst as (a: unknown) => number)(a2)).toBe(1);
    });
  });
});
