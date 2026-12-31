// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7003 — TypeScript lets a caller fill `f: (x: number) => number` with a function of another signature
// (`function h(x: number, y: number = 5)`, a one-parameter function in a two-parameter slot, a value-returning
// function in a `void` slot). The call answers what it does in JavaScript.
import { describe, expect, it } from "vitest";
import { js2Exports } from "../helpers/both-answers.js";
import { evaluateAsJs } from "./standalone-helpers.js";

const APPLY = `function apply(f: (x: number) => number): number { return f(1); }\n`;

const CASES: Record<string, string> = {
  "default-parameter function declaration (the audit repro)": `${APPLY}function h(x: number, y: number = 5): number { return x + y; }
export function test(): number { return apply(h); }`,
  "optional-parameter function declaration": `${APPLY}function h2(x: number, y?: number): number { return x + (y === undefined ? 5 : y); }
export function test(): number { return apply(h2); }`,
  "inline arrow with an optional parameter": `${APPLY}export function test(): number { return apply((x, y?) => x + (y === undefined ? 5 : y)); }`,
  "one-parameter function in a two-parameter slot": `function apply2(f: (x: number, y: number) => number): number { return f(1, 2); }
function one(x: number): number { return x * 10; }
export function test(): number { return apply2(one); }`,
  "value-returning function in a void slot": `let c = 0;
function run(f: (x: number) => void): number { f(1); return c; }
function g(x: number): number { c = x + 1; return 7; }
export function test(): number { return run(g); }`,
  "mismatch forwarded through a same-signature callable parameter": `function inner(f: (x: number) => number): number { return f(1); }
function outer(f: (x: number) => number): number { return inner(f); }
function h(x: number, y: number = 5): number { return x + y; }
export function test(): number { return outer(h); }`,
};

describe("#7003 a closure call takes a function of any signature", () => {
  it.each(Object.entries(CASES))("%s", async (_label, source) => {
    expect((await js2Exports(source)).test!()).toBe(evaluateAsJs(source).test!());
  });
});
