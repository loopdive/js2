// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9355: a fix that the slow spot report suggests takes the place off the report.
import { describe, expect, it } from "vitest";
import { formatPerformanceReport } from "../src/ir/text/format-performance-report.js";
import { performanceReport } from "../src/ir/text/performance-report.js";
import { findSlowSpots, type FoundSpot, functionsOf } from "./helpers/slow-spots.js";

const CALCULATION = "finds out whether + adds or joins text";

const LOOKUP = "looks up a property by name";
const UNKNOWN_CALL = "calls a function that is not known";
const BOX = "puts a number in a box";
const SUM = "let q = 0; for (let i = 0; i < n; i++) q += i;";

/** The place, the fix the report must suggest for it, the program, and the program with the fix made. */
const FIXES = [
  {
    place: { functionName: "f", work: CALCULATION },
    fix: "if `a` and `b` can only be a number, use Number(a) and Number(b)",
    before: "export function f(a, b) { return a + b; }",
    after: "export function f(a, b) { return Number(a) + Number(b); }",
  },
  {
    place: { functionName: "f", work: "compares values of unknown type" },
    fix: "if `a` and `b` can only be a number, use Number(a) and Number(b)",
    before: "export function f(a, b) { return a < b; }",
    after: "export function f(a, b) { return Number(a) < Number(b); }",
  },
  {
    place: { functionName: "f", work: LOOKUP, runs: 10 },
    fix: "if the loop does not change this property of `o`, read it once before the loop",
    before: "export function f(o) { let s = 0; for (let i = 0; i < 9; i++) s += i * o.x; return s; }",
    after: "export function f(o) { let s = 0; const x = o.x; for (let i = 0; i < 9; i++) s += i * x; return s; }",
  },
  {
    place: { functionName: "g", work: UNKNOWN_CALL },
    fix: "if `f` is always the same function, call that by its own name",
    before: "function a(n) { return n + 1; } export function g(f) { return f(1); } g(a);",
    after: "function a(n) { return n + 1; } export function g() { return a(1); } g();",
  },
  {
    place: { functionName: "f", work: BOX, runs: 10 },
    fix: "if `t` can only be a number, make it one from its first value on",
    before: "export function f(o) { let t = o; for (let i = 0; i < 9; i++) t = i; return t; }",
    after: "export function f() { let t = 0; for (let i = 0; i < 9; i++) t = i; return t; }",
  },
  {
    place: { functionName: "h", work: BOX },
    fix: "if `h` can only return a number, return one on every path",
    before: `function h(n) { ${SUM} if (n > 5) return q; } export function g() { return h(1) === h(9); }`,
    after: `function h(n) { ${SUM} return n > 5 ? q : 0; } export function g() { return h(1) === h(9); }`,
  },
] as const;

/** Places for which no fix is known, or for which the ones above are wrong. */
const NO_FIX = [
  ["a lookup outside every loop", LOOKUP, "export function f(o) { return o.x; }"],
  [
    "a lookup in an object that the loop replaces",
    LOOKUP,
    "export function f(p) { let s = 0; while (p) { s += Number(p.v); p = p.next; } return s; }",
  ],
  [
    "a call of a function that the program names",
    UNKNOWN_CALL,
    "function a(n) { return n; } export function g(k) { const f = k ? a : String; return f(1); }",
  ],
  ["a comparison with a text", "compares values of unknown type", "export function f(k) { return k === 'add'; }"],
  ["a parameter that gets numbers", BOX, "export function f(a) { for (let i = 0; i < 9; i++) a = i; return a; }"],
  ["a variable of the module", BOX, "let c = 'a'; export function set(v) { c = Number(v); }"],
  ["a result that other modules take", BOX, "export function h(n) { return n ? 1 : 'a'; }"],
] as const;

const isAt = (place: Partial<FoundSpot>) => (spot: FoundSpot) =>
  Object.entries(place).every(([key, value]) => spot[key as keyof FoundSpot] === value);

describe("#9355 fixes for slow spots", () => {
  it.each(FIXES)("suggests: $fix", ({ place, fix, before, after }) => {
    const slow = findSlowSpots("a.js", before);
    expect(slow.filter(isAt(place))).toContainEqual(expect.objectContaining({ fix }));
    expect(formatPerformanceReport(performanceReport(functionsOf("a.js", before), [], () => undefined))).toContain(
      ` fix: ${fix}\n`,
    );
    expect(findSlowSpots("a.js", after).filter(isAt(place))).toEqual([]);
  });

  it.each(NO_FIX)("suggests nothing for %s", (_name, work, source) => {
    const places = findSlowSpots("a.js", source).filter(isAt({ work }));
    expect(places.length).toBeGreaterThan(0);
    expect(places.map(({ fix }) => fix)).toEqual(places.map(() => undefined));
  });
});
