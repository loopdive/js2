// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #1169a: strings, templates and typeof answer what Node answers.

import { describe, expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

interface Case {
  name: string;
  source: string;
  fn: string;
  args: ReadonlyArray<string | number | boolean>;
}

const CASES: Case[] = [
  // ---- string literal returns ---------------------------------------------
  { name: "string literal", source: `export function f(): string { return "hi"; }`, fn: "f", args: [] },
  { name: "empty string literal", source: `export function f(): string { return ""; }`, fn: "f", args: [] },
  { name: "string literal w/ ascii", source: `export function f(): string { return "abc def"; }`, fn: "f", args: [] },

  // ---- string concat ------------------------------------------------------
  {
    name: "string concat literals",
    source: `export function f(): string { return "foo" + "bar"; }`,
    fn: "f",
    args: [],
  },
  {
    name: "string concat params",
    source: `export function f(a: string, b: string): string { return a + b; }`,
    fn: "f",
    args: ["foo", "bar"],
  },
  {
    name: "string concat 3-way",
    source: `export function f(a: string, b: string, c: string): string { return a + b + c; }`,
    fn: "f",
    args: ["x", "y", "z"],
  },

  // ---- string equality ----------------------------------------------------
  {
    name: "string === equal",
    source: `export function f(a: string, b: string): boolean { return a === b; }`,
    fn: "f",
    args: ["x", "x"],
  },
  {
    name: "string === unequal",
    source: `export function f(a: string, b: string): boolean { return a === b; }`,
    fn: "f",
    args: ["x", "y"],
  },
  {
    name: "string !== unequal",
    source: `export function f(a: string, b: string): boolean { return a !== b; }`,
    fn: "f",
    args: ["x", "y"],
  },
  {
    name: "string !== equal",
    source: `export function f(a: string, b: string): boolean { return a !== b; }`,
    fn: "f",
    args: ["x", "x"],
  },
  {
    name: "string === literal",
    source: `export function f(s: string): boolean { return s === "hi"; }`,
    fn: "f",
    args: ["hi"],
  },

  // ---- .length ------------------------------------------------------------
  {
    name: "string .length empty",
    source: `export function f(s: string): number { return s.length; }`,
    fn: "f",
    args: [""],
  },
  {
    name: "string .length 5",
    source: `export function f(s: string): number { return s.length; }`,
    fn: "f",
    args: ["hello"],
  },
  {
    name: "string .length on literal",
    source: `export function f(): number { return "abcd".length; }`,
    fn: "f",
    args: [],
  },

  // ---- template literals --------------------------------------------------
  {
    name: "template no subs",
    source: `export function f(): string { return \`hello world\`; }`,
    fn: "f",
    args: [],
  },
  {
    name: "template with single string sub",
    source: `export function f(name: string): string { return \`hi \${name}!\`; }`,
    fn: "f",
    args: ["bob"],
  },
  {
    name: "template with two string subs",
    source: `export function f(a: string, b: string): string { return \`<\${a}|\${b}>\`; }`,
    fn: "f",
    args: ["x", "y"],
  },

  // ---- typeof folding -----------------------------------------------------
  {
    name: "typeof number === 'number' true",
    source: `export function f(x: number): boolean { return typeof x === "number"; }`,
    fn: "f",
    args: [42],
  },
  {
    name: "typeof number === 'string' false",
    source: `export function f(x: number): boolean { return typeof x === "string"; }`,
    fn: "f",
    args: [42],
  },
  {
    name: "typeof string === 'string' true",
    source: `export function f(s: string): boolean { return typeof s === "string"; }`,
    fn: "f",
    args: ["x"],
  },
  {
    name: "typeof bool === 'boolean' true",
    source: `export function f(b: boolean): boolean { return typeof b === "boolean"; }`,
    fn: "f",
    args: [true],
  },

  // ---- null compare folding ----------------------------------------------
  {
    name: "x === null on number is false",
    source: `export function f(x: number): boolean { return x === null; }`,
    fn: "f",
    args: [0],
  },
  {
    name: "x !== null on number is true",
    source: `export function f(x: number): boolean { return x !== null; }`,
    fn: "f",
    args: [0],
  },
  {
    name: "null === x on string is false",
    source: `export function f(s: string): boolean { return null === s; }`,
    fn: "f",
    args: ["x"],
  },
];

describe("#1169a: strings and typeof", () => {
  for (const c of CASES) {
    it(c.name, async () => {
      const { js2, node } = await bothAnswers(c.source, c.fn, c.args);
      expect(js2).toEqual(node);
    });
  }
});
