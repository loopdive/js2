// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Let and const: js2 answers what Node answers.

import { describe, expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

const CASES: {
  name: string;
  source: string;
  fn: string;
  args: ReadonlyArray<number | boolean>;
}[] = [
  {
    name: "const single-use",
    source: `export function f(): number { const y = 1; return y; }`,
    fn: "f",
    args: [],
  },
  {
    name: "let single-use",
    source: `export function f(a: number): number { let tmp = a + 1; return tmp * 2; }`,
    fn: "f",
    args: [5],
  },
  {
    name: "const multi-use — return x + x",
    source: `export function f(a: number, b: number): number { const x = a + b; return x + x; }`,
    fn: "f",
    args: [3, 4],
  },
  {
    name: "const multi-use — x * x (square via local)",
    source: `export function f(a: number): number { const x = a + 1; return x * x; }`,
    fn: "f",
    args: [7],
  },
  {
    name: "chain of locals",
    source: `export function f(a: number, b: number): number {
      const sum = a + b;
      const diff = a - b;
      return sum * diff;
    }`,
    fn: "f",
    args: [5, 3],
  },
  {
    name: "local feeds local",
    source: `export function f(a: number): number {
      const x = a * 2;
      const y = x + 1;
      return y;
    }`,
    fn: "f",
    args: [10],
  },
  {
    name: "bool local negated",
    source: `export function f(a: number, b: number): boolean {
      const lt = a < b;
      return !lt;
    }`,
    fn: "f",
    args: [5, 3],
  },
  {
    name: "bool local reused",
    source: `export function f(a: boolean): boolean {
      const t = !a;
      return t || t;
    }`,
    fn: "f",
    args: [false],
  },
  {
    name: "type annotation on local",
    source: `export function f(a: number): number {
      const x: number = a * a;
      return x + 1;
    }`,
    fn: "f",
    args: [4],
  },
  {
    name: "nested use — return x + x + x (triple use)",
    source: `export function f(a: number): number {
      const x = a + 1;
      return x + x + x;
    }`,
    fn: "f",
    args: [3],
  },
  {
    name: "two multi-use locals",
    source: `export function f(a: number, b: number): number {
      const x = a + b;
      const y = a - b;
      return x * x + y * y;
    }`,
    fn: "f",
    args: [3, 2],
  },
  {
    name: "multiple declarators in one let",
    source: `export function f(a: number): number {
      let x = a + 1, y = a - 1;
      return x * y;
    }`,
    fn: "f",
    args: [5],
  },
];

describe("let and const: js2 answers what Node answers", () => {
  for (const c of CASES) {
    it(c.name, async () => {
      const { js2, node } = await bothAnswers(c.source, c.fn, c.args);
      expect(js2).toEqual(node);
    });
  }
});
