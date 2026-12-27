// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The conditional operator: js2 answers what Node answers.

import { describe, expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

const CASES: {
  name: string;
  source: string;
  fn: string;
  args: ReadonlyArray<number | boolean>;
}[] = [
  {
    name: "bool condition, true branch",
    source: `export function f(c: boolean): number { return c ? 1 : 2; }`,
    fn: "f",
    args: [true],
  },
  {
    name: "bool condition, false branch",
    source: `export function f(c: boolean): number { return c ? 1 : 2; }`,
    fn: "f",
    args: [false],
  },
  {
    name: "comparison condition",
    source: `export function f(a: number, b: number): number { return a < b ? a : b; }`,
    fn: "f",
    args: [3, 7],
  },
  {
    name: "comparison condition, other branch",
    source: `export function f(a: number, b: number): number { return a < b ? a : b; }`,
    fn: "f",
    args: [9, 4],
  },
  {
    name: "ternary returning bool",
    source: `export function f(a: number): boolean { return a > 0 ? true : false; }`,
    fn: "f",
    args: [5],
  },
  {
    name: "nested ternary",
    source: `export function f(a: number): number {
      return a > 0 ? (a > 10 ? 100 : 10) : 0;
    }`,
    fn: "f",
    args: [7],
  },
  {
    name: "ternary with let and multi-use",
    source: `export function f(a: number, b: number): number {
      const m = a * b;
      return m > 0 ? m + 1 : m - 1;
    }`,
    fn: "f",
    args: [3, 4],
  },
  {
    name: "ternary in arithmetic",
    source: `export function f(a: number): number {
      return 10 + (a > 0 ? a : -a);
    }`,
    fn: "f",
    args: [-3],
  },
];

describe("the conditional operator: js2 answers what Node answers", () => {
  for (const c of CASES) {
    it(c.name, async () => {
      const { js2, node } = await bothAnswers(c.source, c.fn, c.args);
      expect(js2).toEqual(node);
    });
  }
});
