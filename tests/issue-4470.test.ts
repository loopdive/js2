// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #4470 — IR adoption of DESTRUCTURING for-of heads (`for (const [p, q] of …)`).
//
// ADOPTED 2026-08-29 by #5166. This file used to pin the OPPOSITE: the reject
// arm named by the `ForOfStatement` row (`nontail-forof`, #3583) was never the
// constraint — a destructuring head's source is the for-of ELEMENT, so the
// element has to be an indexable vec, and the IR could not represent a vec
// whose element is a vec at two independent layers:
//
//   1. `resolvePositionType` (src/codegen/index.ts) threw on a `number[]`
//      element (it resolves to `irVec`, which matched no elemVal arm).
//   2. `prepared-vector-support.ts` accepted element ValTypes f64 / i32 /
//      externref only, so a `vec<vec<externref>>` (`string[][]`) was refused
//      there — as an untyped `invariant`, i.e. a HARD compile error, until
//      #4486 typed it as a soft withdrawal.
//
// #5166 fixed BOTH by mirroring legacy's own carrier: a vec-typed element is
// registered as a concrete `ref null $__vec_<inner>` and travels the existing
// `ref_<idx>` element path (no anyref, no cast-on-get). With that in place the
// head lift is what #4470 predicted — leaf reads emitted inside the body
// collector, one per iteration, off the element slot.
//
// What this file pins now:
//
//   A. the selector contract: simple array-pattern heads CLAIM; defaults,
//      rest, nesting and OBJECT patterns still reject, on their own arms;
//   B. the runtime SEMANTICS of destructuring for-of heads, checked against
//      Node — these were the contract the adoption had to preserve, and did;
//   C. the CARRIER itself: `number[][]` and `string[][]` now emit IR bodies.

import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildImports, instantiateWasm } from "../src/runtime.js";

/** Compile, instantiate, call `main`. */
async function runMain(source: string): Promise<unknown> {
  const r = await compile(source, { fileName: "issue-4470.ts" });
  expect(r.success, r.errors.map((e) => e.message).join("\n")).toBe(true);
  const imports = buildImports(r.imports, {}, r.stringPool);
  const { instance } = await instantiateWasm(r.binary, imports.env, imports.string_constants);
  imports.setExports?.(instance.exports as Record<string, Function>);
  return (instance.exports as Record<string, () => unknown>).main!();
}

// ---------------------------------------------------------------------------
// B. Runtime semantics of destructuring for-of heads (currently legacy).
//
// These must keep passing through any future adoption — they are the contract,
// not an implementation detail. Each is checked against Node running the same
// source with the type annotations stripped.
// ---------------------------------------------------------------------------

describe("#4470 B — destructuring for-of head semantics match Node", () => {
  const PROGRAMS: Array<{ name: string; src: string }> = [
    {
      name: "[a, b] binds both leaves per iteration",
      src: `export function main(): number {
        const rows: number[][] = [[1, 2], [3, 4], [5, 6]];
        let s = 0;
        for (const [a, b] of rows) { s += a * 10 + b; }
        return s;
      }`,
    },
    {
      name: "[a] ignores the tail of a longer element",
      src: `export function main(): number {
        const rows: number[][] = [[7, 99], [8, 99]];
        let s = 0;
        for (const [a] of rows) { s += a; }
        return s;
      }`,
    },
    {
      name: "[, b] skips index 0",
      src: `export function main(): number {
        const rows: number[][] = [[1, 2], [3, 4]];
        let s = 0;
        for (const [, b] of rows) { s += b; }
        return s;
      }`,
    },
    {
      name: "let head — the leaf is re-bound fresh each iteration",
      src: `export function main(): number {
        const rows: number[][] = [[1, 2], [3, 4]];
        let s = 0;
        for (let [a, b] of rows) { a = a + 1; s += a * 10 + b; }
        return s;
      }`,
    },
    {
      name: "break and continue in a destructuring-head body",
      src: `export function main(): number {
        const rows: number[][] = [[0, 5], [2, 3], [9, 0], [4, 4]];
        let s = 0;
        for (const [a, b] of rows) {
          if (a === 0) continue;
          if (b === 0) break;
          s += a * 10 + b;
        }
        return s;
      }`,
    },
    {
      name: "empty iterable binds nothing and runs the body zero times",
      src: `export function main(): number {
        const rows: number[][] = [];
        let s = 7;
        for (const [a, b] of rows) { s += a + b; }
        return s;
      }`,
    },
    {
      name: "nested for-of: identifier head outside, pattern head inside",
      src: `export function main(): number {
        const grid: number[][][] = [[[1, 2], [3, 4]], [[5, 6]]];
        let s = 0;
        for (const rows of grid) { for (const [a, b] of rows) { s += a * 10 + b; } }
        return s;
      }`,
    },
    {
      name: "a default in the head fills a missing element",
      src: `export function main(): number {
        const rows: number[][] = [[1], [2, 3]];
        let s = 0;
        for (const [a, b = 50] of rows) { s += a + b; }
        return s;
      }`,
    },
  ];

  for (const p of PROGRAMS) {
    it(p.name, async () => {
      // Node reference: same source, annotations stripped, `export` dropped.
      const js = p.src.replace("export function main(): number", "function main()").replace(/:\s*number(\[\])*/g, "");
      const expected = new Function(`${js}; return main();`)() as number;
      await expect(runMain(p.src)).resolves.toBe(expected);
    });
  }

  it("a missing leaf is undefined", async () => {
    const src = `export function main(): number {
      const rows: number[][] = [[1], [2, 3]];
      let s = 0;
      for (const [a, b] of rows) { s += b === undefined ? 100 : b; }
      return s;
    }`;
    await expect(runMain(src)).resolves.toBe(103);
  });
});

// ---------------------------------------------------------------------------
// C. The CARRIER — the thing that was the blocker.
//
// A destructuring head needs the for-of ELEMENT to be an indexable vec. These
// assertions used to record that no such carrier existed; #5166 built it, so
// they now record the positive: a vec whose element is a vec resolves, and the
// unit emits an IR body.
// ---------------------------------------------------------------------------
