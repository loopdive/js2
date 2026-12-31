// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("for-of destructuring with nested rest-in-rest", () => {
  itAnswersAsNode([
    [
      "for (const [...[...x]] of [values]) extracts inner rest as vec",
      `export function test(): f64 {
  const values: number[] = [1, 2, 3];
  const arr: number[][] = [values];
  let ok = 0;
  for (const [...[...x]] of arr) {
    if (x.length !== 3) return 10;
    if (x[0] !== 1) return 11;
    if (x[1] !== 2) return 12;
    if (x[2] !== 3) return 13;
    ok = 1;
  }
  return ok;
}`,
      { test: [] },
    ],
    [
      "for (let [...[...x]] of ...) with let binding",
      `export function test(): f64 {
  const values: number[] = [10, 20];
  const arr: number[][] = [values];
  let sum = 0;
  for (let [...[...x]] of arr) {
    sum = x[0] + x[1];
  }
  return sum === 30 ? 1 : sum;
}`,
      { test: [] },
    ],
    [
      "top-level const [...[...x]] = values (unchanged — already worked)",
      `export function test(): f64 {
  const values: number[] = [1, 2, 3];
  const [...[...x]] = values;
  return x.length === 3 && x[0] === 1 && x[2] === 3 ? 1 : 0;
}`,
      { test: [] },
    ],
    [
      "single rest in for-of still works (regression guard)",
      `export function test(): f64 {
  const values: number[] = [1, 2, 3];
  let sum = 0;
  for (const [...x] of [values]) {
    sum += x[0] + x[1] + x[2];
  }
  return sum === 6 ? 1 : 0;
}`,
      { test: [] },
    ],
  ]);
});
