// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#2136 numeric-truthiness loops claim through IR", () => {
  itAnswersAsNode([
    [
      "whileTruthy",
      `export function f(n: number): number {
  let s = 0; let k = n;
  while (k) { s = s + k; k = k - 1; }
  return s;
}`,
      { f: [3] },
    ],
    [
      "forTruthy",
      `export function f(n: number): number {
  let s = 0;
  for (let k = n; k; k = k - 1) { s = s + k; }
  return s;
}`,
      { f: [3] },
    ],
    [
      "whileCmp",
      `export function f(n: number): number {
  let s = 0; let k = n;
  while (k > 0) { s = s + k; k = k - 1; }
  return s;
}`,
      { f: [3] },
    ],
    [
      "NaN condition is falsy — loop body never runs",
      `export function f(n: number): number {
      let k = 0 / 0; let s = 7;
      while (k) { s = s + 1; }
      return s;
    }`,
      { f: [3] },
    ],
  ]);
});
