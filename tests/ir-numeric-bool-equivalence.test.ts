// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Numbers and booleans: js2 answers what Node answers.

import { describe, expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

const CASES: {
  name: string;
  source: string;
  fn: string;
  args: ReadonlyArray<number | boolean>;
}[] = [
  // literals
  { name: "number literal", source: `export function f(): number { return 42; }`, fn: "f", args: [] },
  { name: "number decimal", source: `export function f(): number { return 3.14; }`, fn: "f", args: [] },
  { name: "bool true", source: `export function f(): boolean { return true; }`, fn: "f", args: [] },
  { name: "bool false", source: `export function f(): boolean { return false; }`, fn: "f", args: [] },
  // params
  { name: "param identity", source: `export function f(x: number): number { return x; }`, fn: "f", args: [7] },
  {
    name: "param identity bool",
    source: `export function f(b: boolean): boolean { return b; }`,
    fn: "f",
    args: [true],
  },
  // arithmetic
  {
    name: "add",
    source: `export function f(a: number, b: number): number { return a + b; }`,
    fn: "f",
    args: [2, 3],
  },
  {
    name: "sub",
    source: `export function f(a: number, b: number): number { return a - b; }`,
    fn: "f",
    args: [10, 3],
  },
  {
    name: "mul",
    source: `export function f(a: number, b: number): number { return a * b; }`,
    fn: "f",
    args: [4, 5],
  },
  {
    name: "div",
    source: `export function f(a: number, b: number): number { return a / b; }`,
    fn: "f",
    args: [20, 4],
  },
  // unary
  { name: "neg", source: `export function f(a: number): number { return -a; }`, fn: "f", args: [5] },
  { name: "unary plus", source: `export function f(a: number): number { return +a; }`, fn: "f", args: [9] },
  { name: "not true", source: `export function f(b: boolean): boolean { return !b; }`, fn: "f", args: [true] },
  { name: "not false", source: `export function f(b: boolean): boolean { return !b; }`, fn: "f", args: [false] },
  // comparisons → bool
  {
    name: "lt true",
    source: `export function f(a: number, b: number): boolean { return a < b; }`,
    fn: "f",
    args: [2, 3],
  },
  {
    name: "lt false",
    source: `export function f(a: number, b: number): boolean { return a < b; }`,
    fn: "f",
    args: [3, 2],
  },
  {
    name: "le",
    source: `export function f(a: number, b: number): boolean { return a <= b; }`,
    fn: "f",
    args: [3, 3],
  },
  {
    name: "gt",
    source: `export function f(a: number, b: number): boolean { return a > b; }`,
    fn: "f",
    args: [5, 2],
  },
  {
    name: "ge",
    source: `export function f(a: number, b: number): boolean { return a >= b; }`,
    fn: "f",
    args: [2, 2],
  },
  {
    name: "eq number",
    source: `export function f(a: number, b: number): boolean { return a === b; }`,
    fn: "f",
    args: [2, 2],
  },
  {
    name: "ne number",
    source: `export function f(a: number, b: number): boolean { return a !== b; }`,
    fn: "f",
    args: [2, 3],
  },
  {
    name: "eq bool",
    source: `export function f(a: boolean, b: boolean): boolean { return a === b; }`,
    fn: "f",
    args: [true, false],
  },
  // logical (bool operands)
  {
    name: "and t t",
    source: `export function f(a: boolean, b: boolean): boolean { return a && b; }`,
    fn: "f",
    args: [true, true],
  },
  {
    name: "and t f",
    source: `export function f(a: boolean, b: boolean): boolean { return a && b; }`,
    fn: "f",
    args: [true, false],
  },
  {
    name: "or f t",
    source: `export function f(a: boolean, b: boolean): boolean { return a || b; }`,
    fn: "f",
    args: [false, true],
  },
  // nested
  {
    name: "compound arithmetic",
    source: `export function f(a: number, b: number): number { return (a + b) * (a - b); }`,
    fn: "f",
    args: [5, 3],
  },
  {
    name: "chained compare",
    source: `export function f(a: number, b: number, c: number): boolean { return a < b && b < c; }`,
    fn: "f",
    args: [1, 2, 3],
  },
  {
    name: "paren unary",
    source: `export function f(a: number): number { return -(a * 2); }`,
    fn: "f",
    args: [3],
  },
];

describe("numbers and booleans: js2 answers what Node answers", () => {
  for (const c of CASES) {
    it(c.name, async () => {
      const { js2, node } = await bothAnswers(c.source, c.fn, c.args);
      expect(js2).toEqual(node);
    });
  }
});
