// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #1181: for-of over an array answers what Node answers.

import { describe, expect, it } from "vitest";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";

interface Case {
  name: string;
  source: string;
}

/** `fn` of the array that `builder` makes and JavaScript passes on. */
async function answers(source: string) {
  const [js2, node] = [await js2Exports(source), nodeExports(source)].map(({ builder, fn }) => fn!(builder!()));
  return { js2, node };
}

const CASES: Case[] = [
  // ---- 1. last-element kernel (slot binding + slot.write in body) -----------
  {
    name: "for-of (T[]): last-element returns last value",
    source: `
      export function builder(): number[] { return [10, 20, 30]; }
      export function fn(arr: number[]): number {
        let result = 0;
        for (const x of arr) { result = x; }
        return result;
      }
    `,
  },

  // ---- 2. Array<T> param (parallel to T[] — both shapes recognised) -------
  {
    name: "for-of (Array<T>): same as last-element kernel",
    source: `
      export function builder(): number[] { return [5, 15, 25]; }
      export function fn(arr: Array<number>): number {
        let result = 0;
        for (const x of arr) { result = x; }
        return result;
      }
    `,
  },

  // ---- 3. accumulator pattern (slot.read + slot.write inside body) --------
  {
    name: "for-of: sum via plain assignment (sum = sum + x)",
    source: `
      export function builder(): number[] { return [1, 2, 3, 4, 5]; }
      export function fn(arr: number[]): number {
        let sum = 0;
        for (const x of arr) { sum = sum + x; }
        return sum;
      }
    `,
  },

  // ---- 4. compound assignment desugaring (`+=`) ---------------------------
  {
    name: "for-of: sum via compound assignment (sum += x)",
    source: `
      export function builder(): number[] { return [1, 2, 3, 4, 5]; }
      export function fn(arr: number[]): number {
        let sum = 0;
        for (const x of arr) { sum += x; }
        return sum;
      }
    `,
  },

  // ---- 5. empty array (no iterations, slot keeps initial value) -----------
  {
    name: "for-of: empty array returns initializer",
    source: `
      export function builder(): number[] { return []; }
      export function fn(arr: number[]): number {
        let result = 42;
        for (const x of arr) { result = x; }
        return result;
      }
    `,
  },

  // ---- 6. single-element array ---------------------------------------------
  {
    name: "for-of: single-element array",
    source: `
      export function builder(): number[] { return [99]; }
      export function fn(arr: number[]): number {
        let result = 0;
        for (const x of arr) { result = x; }
        return result;
      }
    `,
  },

  // ---- 7. multiple compound ops (`*=`) -------------------------------------
  {
    name: "for-of: product via *=",
    source: `
      export function builder(): number[] { return [2, 3, 4]; }
      export function fn(arr: number[]): number {
        let product = 1;
        for (const x of arr) { product *= x; }
        return product;
      }
    `,
  },
];

describe("#1181 — vec for-of through IR (slice 6 part 2)", () => {
  for (const tc of CASES) {
    it(tc.name, async () => {
      const { js2, node } = await answers(tc.source);
      expect(js2).toBe(node);
    });
  }
});

describe("#1181 — nested for-of produces stable, non-overlapping slot indices", () => {
  it("nested for-of: outer + inner each get their own slots", async () => {
    const source = `
      export function builder(): number[] { return [1, 2, 3]; }
      export function fn(arr: number[]): number {
        let total = 0;
        for (const x of arr) {
          for (const y of arr) {
            total = total + x * y;
          }
        }
        return total;
      }
    `;
    const { js2 } = await answers(source);
    expect(js2).toBe(36); // (1 + 2 + 3) * (1 + 2 + 3)
  });
});
