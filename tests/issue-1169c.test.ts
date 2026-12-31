// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #1169c: closures and captured variables answer what Node answers.

import { describe, expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

interface Case {
  name: string;
  source: string;
  fn: string;
  args: ReadonlyArray<string | number | boolean>;
}

// Slice 3 cases — each builds + calls one or more closures inside the
// outer function so the host marshalling boundary stays primitive.
const CASES: Case[] = [
  // ---- nested function declaration with no captures ----------------------
  {
    name: "nested fn no-capture",
    source: `export function f(): number { function inner(y: number): number { return y * 2; } return inner(7); }`,
    fn: "f",
    args: [],
  },

  // ---- nested function with read-only capture ----------------------------
  {
    name: "nested fn 1-capture readonly",
    source: `export function f(x: number): number { function inner(y: number): number { return x + y; } return inner(2); }`,
    fn: "f",
    args: [10],
  },
  {
    name: "nested fn 2-captures readonly",
    source: `export function f(x: number, z: number): number { function inner(y: number): number { return x + y + z; } return inner(2); }`,
    fn: "f",
    args: [10, 3],
  },
  {
    name: "nested fn called twice",
    source: `export function f(x: number): number { function inner(y: number): number { return x + y; } return inner(2) + inner(3); }`,
    fn: "f",
    args: [10],
  },

  // ---- arrow function as const, no captures ------------------------------
  {
    name: "arrow no-capture",
    source: `export function f(): number { const inc = (y: number): number => y + 1; return inc(5); }`,
    fn: "f",
    args: [],
  },

  // ---- arrow with read-only capture --------------------------------------
  {
    name: "arrow 1-capture readonly",
    source: `export function f(x: number): number { const inc = (y: number): number => x + y; return inc(2); }`,
    fn: "f",
    args: [10],
  },
  {
    name: "arrow 1-capture string",
    source: `export function f(s: string): string { const wrap = (t: string): string => s + t; return wrap("X"); }`,
    fn: "f",
    args: ["A"],
  },

  // ---- function expression -----------------------------------------------
  {
    name: "anon function expression",
    source: `export function f(x: number): number { const g = function(y: number): number { return x + y; }; return g(2); }`,
    fn: "f",
    args: [10],
  },

  // ---- mutable capture (ref cell) ----------------------------------------
  {
    name: "mutable capture closure-write",
    source: `export function f(): number { let count = 0; const inc = (): number => { count = count + 1; return count; }; inc(); inc(); inc(); return count; }`,
    fn: "f",
    args: [],
  },

  // ---- transitive readonly captures --------------------------------------
  {
    name: "transitive readonly",
    source: `export function f(x: number): number { const a = (y: number): number => x + y; const b = (z: number): number => a(z) + x; return b(2); }`,
    fn: "f",
    args: [10],
  },

  // ---- composition with slice 1 ------------------------------------------
  {
    name: "closure returning string concat",
    source: `export function f(): number { const greet = (n: string): string => "hi " + n; return greet("world").length; }`,
    fn: "f",
    args: [],
  },

  // ---- ternary returning closure call -----------------------------------
  {
    name: "ternary on closure result",
    source: `export function f(b: boolean): number { const inc = (y: number): number => y + 1; return b ? inc(5) : inc(10); }`,
    fn: "f",
    args: [true],
  },
];

describe("#1169c: closures and captured variables", () => {
  for (const c of CASES) {
    it(c.name, async () => {
      const { js2, node } = await bothAnswers(c.source, c.fn, c.args);
      expect(js2).toEqual(node);
    });
  }
});
