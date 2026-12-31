// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #1169b: object literals and property reads answer what Node answers.

import { describe, expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

interface Case {
  name: string;
  source: string;
  fn: string;
  args: ReadonlyArray<string | number | boolean>;
}

// Slice-2 test cases. Each builds an object literal inside the function
// (so the host marshalling boundary stays primitive) and reads a field
// or composes with slice-1 string ops.
const CASES: Case[] = [
  // ---- single-field literal ----------------------------------------------
  {
    name: "literal field read .x",
    source: `export function f(): number { const o = { x: 42 }; return o.x; }`,
    fn: "f",
    args: [],
  },

  // ---- two-field literal -------------------------------------------------
  {
    name: "literal two fields summed",
    source: `export function f(): number { const o = { a: 1, b: 2 }; return o.a + o.b; }`,
    fn: "f",
    args: [],
  },

  // ---- shorthand --------------------------------------------------------
  {
    name: "shorthand property",
    source: `export function f(x: number): number { const o = { x }; return o.x; }`,
    fn: "f",
    args: [42],
  },

  // ---- string field -----------------------------------------------------
  {
    name: "string field length",
    source: `export function f(): number { const o = { name: "hello" }; return o.name.length; }`,
    fn: "f",
    args: [],
  },

  // ---- boolean field ----------------------------------------------------
  {
    name: "boolean field returns through",
    source: `export function f(b: boolean): boolean { const o = { flag: b }; return o.flag; }`,
    fn: "f",
    args: [true],
  },

  // ---- element access (string-literal key) -----------------------------
  {
    name: "element access string-literal key",
    source: `export function f(): number { const o = { x: 99 }; return o["x"]; }`,
    fn: "f",
    args: [],
  },

  // ---- canonical ordering — same shape, different source order --------
  {
    name: "field order independent (a-then-b vs b-then-a)",
    source: `export function f(): number { const o1 = { a: 10, b: 1 }; const o2 = { b: 1, a: 10 }; return o1.a + o2.a; }`,
    fn: "f",
    args: [],
  },

  // ---- nested objects ---------------------------------------------------
  {
    name: "nested object access",
    source: `export function f(): number { const o = { a: { b: 7 } }; return o.a.b; }`,
    fn: "f",
    args: [],
  },

  // ---- composition with slice 1 ----------------------------------------
  {
    name: "object string field concat",
    source: `export function f(): string { const o = { greeting: "hi" }; return o.greeting + " world"; }`,
    fn: "f",
    args: [],
  },
  {
    name: "object + typeof",
    source: `export function f(): boolean { const o = { x: 1 }; return typeof o.x === "number"; }`,
    fn: "f",
    args: [],
  },

  // ---- conditional with object branches --------------------------------
  {
    name: "ternary on field",
    source: `export function f(b: boolean): number { const o = { x: 5, y: 7 }; return b ? o.x : o.y; }`,
    fn: "f",
    args: [true],
  },
];

describe("#1169b: object literals and property reads", () => {
  for (const c of CASES) {
    it(c.name, async () => {
      const { js2, node } = await bothAnswers(c.source, c.fn, c.args);
      expect(js2).toEqual(node);
    });
  }
});
