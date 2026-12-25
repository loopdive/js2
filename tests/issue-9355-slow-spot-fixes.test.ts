// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9355: a fix that the slow spot report suggests takes the place off the report.
import { describe, expect, it } from "vitest";
import { findSlowSpots } from "../scripts/annotate-ir.mts";
import { formatSlowSpots, type SlowSpot } from "../src/ir/text/slow-spots.js";

const CALCULATION = "finds out whether + adds or joins text";

/** The place, the fix the report must suggest for it, the program, and the program with the fix made. */
const FIXES = [
  {
    place: { functionName: "f", work: CALCULATION },
    fix: "if `a` is always a number, use Number(a)",
    before: "export function f(a, b) { return a + b; }",
    after: "export function f(a, b) { return Number(a) + Number(b); }",
  },
  {
    place: { functionName: "f", work: "compares values of unknown type" },
    fix: "if `a` is always a number, use Number(a)",
    before: "export function f(a) { return a == 3; }",
    after: "export function f(a) { return Number(a) == 3; }",
  },
  {
    place: { functionName: "f", work: CALCULATION, runs: 10 },
    fix: "if `s` is always a number, store only literals and results of Number() in it",
    before: "export function f(o) { let s = 0; for (let i = 0; i < 9; i++) s += o[i]; return s; }",
    after: "export function f(o) { let s = 0; for (let i = 0; i < 9; i++) s += Number(o[i]); return s; }",
  },
  {
    place: { functionName: "f", work: "looks up a property by name", runs: 10 },
    fix: "if the loop does not change the property, read it once before the loop",
    before: "export function f(o) { let s = 0; for (let i = 0; i < 9; i++) s += i * o.x; return s; }",
    after: "export function f(o) { let s = 0; const x = o.x; for (let i = 0; i < 9; i++) s += i * x; return s; }",
  },
  {
    place: { functionName: "g", work: "calls a function that is not known" },
    fix: "if `f` is always the same function, call that by its own name",
    before: "function a(n) { return n + 1; } export function g(f) { return f(1); } g(a);",
    after: "function a(n) { return n + 1; } export function g() { return a(1); } g();",
  },
  {
    place: { functionName: "f", work: "puts a number in a box", runs: 10 },
    fix: "keep `t` for numbers only, from its first value on",
    before: "let t = 'a'; export function f() { for (let i = 0; i < 9; i++) t = i; return t; }",
    after: "let t = 0; export function f() { for (let i = 0; i < 9; i++) t = i; return t; }",
  },
  {
    place: { functionName: "h", work: "puts a number in a box" },
    fix: "if only this program calls the function, return a number at every `return`",
    before:
      "function h(n) { let q = 0; for (let i = 0; i < n; i++) q += i; return n > 5 ? 'a' : q; } export function g() { return h(1) === h(9); }",
    after:
      "function h(n) { let q = 0; for (let i = 0; i < n; i++) q += i; return n > 5 ? 0 : q; } export function g() { return h(1) === h(9); }",
  },
] as const;

const isAt = (place: Partial<SlowSpot>) => (spot: SlowSpot) =>
  Object.entries(place).every(([key, value]) => spot[key as keyof SlowSpot] === value);

describe("#9355 fixes for slow spots", () => {
  it.each(FIXES)("suggests: $fix", ({ place, fix, before, after }) => {
    const slow = findSlowSpots("a.js", before);
    expect(slow.filter(isAt(place))).toContainEqual(expect.objectContaining({ fix }));
    expect(formatSlowSpots("a.js", slow)).toContain(`\n${" ".repeat(11)}fix: ${fix}\n`);
    expect(findSlowSpots("a.js", after).filter(isAt(place))).toEqual([]);
  });

  it("suggests nothing for a lookup outside every loop, and never to replace a function's own name", () => {
    const lookup = findSlowSpots("a.js", "export function f(o) { return o.x; }");
    expect(lookup.filter(isAt({ work: "looks up a property by name" })).map(({ fix }) => fix)).not.toContainEqual(
      expect.any(String),
    );
    const chosen = "function a(n) { return n; } export function g(k) { const f = k ? a : String; return f(1); }";
    const calls = findSlowSpots("a.js", chosen).filter(isAt({ work: "calls a function that is not known" }));
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.filter(({ fix }) => fix !== undefined)).toEqual([]);
  });
});
