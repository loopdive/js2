// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #2856 (follow-on to #1979) — non-terminating `if (cond) <stmt>;` guard at a
// NON-void, non-tail body position: the rest of the body still runs.
import { describe, expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";

async function expectAnswer(source: string, fn: string, args: unknown[], expected: unknown): Promise<void> {
  expect((await js2Exports(source))[fn]!(...args)).toBe(expected);
}

describe("#2856 — non-terminating if-guard at non-void body position", () => {
  it("simple `if (cond) x = e;` guard then value return", async () => {
    // The minimal fdow shape: a mutation guard followed by more statements.
    await expectAnswer(
      `export function f(m: number, y: number): number {
         let yr = y;
         if (m < 2) yr = yr - 1;
         return yr * 10 + m;
       }`,
      "f",
      [1, 2000],
      // m=1 < 2 → yr = 1999; 1999*10 + 1 = 19991
      19991,
    );
  });

  it("guard NOT taken — rest still runs with the unmutated value", async () => {
    await expectAnswer(
      `export function f(m: number, y: number): number {
         let yr = y;
         if (m < 2) yr = yr - 1;
         return yr * 10 + m;
       }`,
      "f",
      [5, 2000],
      // m=5 ≥ 2 → yr stays 2000; 2000*10 + 5 = 20005
      20005,
    );
  });

  it("Zeller-style day-of-week (the `fdow` corpus function)", async () => {
    const src = `export function fdow(y: number, m: number): number {
      const t = [0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4];
      let yr = y;
      if (m < 2) yr = yr - 1;
      const d = (yr + ((yr / 4) | 0) - ((yr / 100) | 0) + ((yr / 400) | 0) + t[m] + 1) % 7;
      return (d + 6) % 7;
    }`;
    // Verify across a range of (y, m) pairs to exercise both guard arms.
    const oracle = (y: number, m: number): number => {
      let yr = y;
      if (m < 2) yr = yr - 1;
      const d =
        (yr + ((yr / 4) | 0) - ((yr / 100) | 0) + ((yr / 400) | 0) + [0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4][m]! + 1) % 7;
      return (d + 6) % 7;
    };
    for (const [y, m] of [
      [2026, 0],
      [2026, 1],
      [2026, 6],
      [2000, 11],
      [1999, 2],
    ] as const) {
      await expectAnswer(src, "fdow", [y, m], oracle(y, m));
    }
  });

  it("block then-arm with multiple mutations", async () => {
    await expectAnswer(
      `export function f(a: number): number {
         let x = 1;
         let y = 2;
         if (a > 0) { x = x + a; y = y + a; }
         return x * 100 + y;
       }`,
      "f",
      [5],
      // x=6, y=7 → 607
      607,
    );
  });

  it("multiple consecutive guards before the tail", async () => {
    await expectAnswer(
      `export function f(a: number, b: number): number {
         let acc = 0;
         if (a > 0) acc = acc + 10;
         if (b > 0) acc = acc + 1;
         return acc;
       }`,
      "f",
      [1, 0],
      10,
    );
  });

  it("evaluates a side-effecting guard once", async () => {
    const source = `
      let hits = 0;
      function probe(flag: number): boolean {
        hits = hits + 1;
        if (flag > 0) return true;
        return false;
      }
      export function f(flag: number): number {
        let value = 0;
        if (probe(flag)) value = 10;
        return value + hits;
      }
    `;
    await expectAnswer(source, "f", [1], 11);
    await expectAnswer(source, "f", [0], 1);
  });

  it("nested non-terminating guard `if (c1) if (c2) x = e;`", async () => {
    await expectAnswer(
      `export function f(a: number, b: number): number {
         let x = 0;
         if (a > 0) if (b > 0) x = a + b;
         return x;
       }`,
      "f",
      [3, 4],
      7,
    );
  });

  it("guard followed by a loop that reads the mutated local", async () => {
    await expectAnswer(
      `export function f(n: number): number {
         let base = 0;
         if (n > 5) base = 100;
         let s = base;
         for (let i = 0; i < n; i++) s = s + i;
         return s;
       }`,
      "f",
      [10],
      // base=100; sum 0..9 = 45 → 145
      145,
    );
  });

  it("terminating then-arm (early return)", async () => {
    await expectAnswer(
      `export function f(n: number): number {
         if (n < 0) return -1;
         return n * 2;
       }`,
      "f",
      [21],
      42,
    );
  });
});
