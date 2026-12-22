// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8402 — Math members through a function value on the Prepared path, and Math.random. The realm calls a member
// natively when its intrinsic is exact on every input (`EXACT_MATH_METHODS`: a backend plan, or a library body the
// contract marks `exact`, bound here to the stdlib's `EXACT_MATH_LIBRARY`) and `random`; a legacy library member is
// a held value whose call stays the run-time abort (#7564: never a wrong value).
//
// Each program computes `out` and is checked against node, with a wrong answer that must throw
// (tests/helpers/prepared-node-agreement.ts), under the test262 runner's options.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EXACT_MATH_METHODS,
  MATH_RANDOM,
  NUMERIC_MATH_METHODS,
  REALM_MATH_ALGORITHMS,
  type MathLibraryState,
} from "../src/shared/contracts/math-methods.js";
import { EXACT_MATH_LIBRARY, mathLibraryClosure, mathLibraryMember } from "../src/stdlib/math/index.js";
import { NATIVE_REALM_CATALOG } from "../src/runtime/contracts/native-realm-catalog.js";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;

/** Appends a number to `out`, telling -0 from +0 and naming NaN. */
const ADD = `var out = "";
function add(v) { var s = "" + v; if (v !== v) s = "NaN"; else if (v === 0) { if (1 / v > 0) s = "+0"; else s = "-0"; } out = out + s + ","; }`;

describe("#8402 — the contract's exactness marks are the stdlib's", () => {
  it("marks a member exact exactly when its intrinsic has no legacy formula", () => {
    const exact = new Set(EXACT_MATH_LIBRARY.map(mathLibraryMember));
    const marks = Object.entries(NUMERIC_MATH_METHODS).map(([name, plan]) => {
      const library: MathLibraryState | undefined = "library" in plan ? plan.library : undefined;
      const body = mathLibraryClosure([name]).some((fn) => mathLibraryMember(fn) === name);
      return [name, library, body] as const;
    });
    for (const [name, library, body] of marks) {
      // A backend plan has no library body; a library body's mark says whether it agrees with node.
      expect([name, library]).toEqual([name, body ? (exact.has(name) ? "exact" : "legacy") : undefined]);
    }
    expect(marks.filter(([, library]) => library === "legacy").map(([name]) => name)).toEqual([
      "asinh",
      "acosh",
      "atanh",
      "cbrt",
      "sin",
      "cos",
      "tan",
      "sinh",
      "cosh",
      "tanh",
      "expm1",
      "log10",
      "log1p",
      "log2",
    ]);
  });

  it("derives the realm's native Math algorithms from the exact members and random", () => {
    expect(REALM_MATH_ALGORITHMS).toEqual([...EXACT_MATH_METHODS, MATH_RANDOM]);
    const native = NATIVE_REALM_CATALOG.intrinsics.filter(
      (row) => row.id.startsWith("%Math.") && row.callable && row.callable.implementation !== "unavailable",
    );
    expect(native.map((row) => row.id)).toEqual(REALM_MATH_ALGORITHMS.map((name) => `%Math.${name}%`));
    expect(EXACT_MATH_METHODS).toEqual(
      Object.keys(NUMERIC_MATH_METHODS).filter(
        (name) =>
          !("library" in NUMERIC_MATH_METHODS[name as keyof typeof NUMERIC_MATH_METHODS]) ||
          EXACT_MATH_LIBRARY.some((fn) => mathLibraryMember(fn) === name),
      ),
    );
  });
});

describe("#8402 — exact Math members called through a value agree with node", () => {
  it.each([
    [
      "saved members convert their parameters after evaluating every argument",
      `${ADD}
var floor = Math.floor, abs = Math.abs, imul = Math.imul, clz32 = Math.clz32, fround = Math.fround, sqrt = Math.sqrt;
var ceil = Math.ceil, trunc = Math.trunc, exp = Math.exp, round = Math.round, sign = Math.sign, atan = Math.atan;
var asin = Math.asin, acos = Math.acos, log = Math.log, max = Math.max, min = Math.min;
var trace = "";
var o = { valueOf: function () { trace += "v"; return -2.5; } };
function extra() { trace += "e"; return 9; }
add(floor(o, extra())); add(abs(-0)); add(abs("-3")); add(imul(0xffffffff, 5)); add(imul(3)); add(clz32(1)); add(clz32());
add(fround(5.5)); add(fround(5.05)); add(sqrt(-1)); add(sqrt(2)); add(ceil(-0.5)); add(trunc(-4.7)); add(exp(1));
add(round(-2.5)); add(round(2.5)); add(round("x")); add(sign(-3)); add(sign(-0)); add(atan(1)); add(asin(2)); add(acos(1));
add(log(0)); add(log(extra(), extra())); add(max()); add(min()); add(max(1, "3", o)); add(min(-0, 0)); add(floor()); add(sign());
out += trace;`,
    ],
    [
      "a member passed as an argument is called with the caller's arguments (S13.2.1_A5_T2's shape)",
      `${ADD}
function apply(f, x) { return f(x); }
add(apply(Math.abs, -7)); add(apply(Math.exp, 0)); add(apply(Math.round, 0.5)); add(apply(Math.atan2, 1));
var pairs = [[Math.pow, 2, 10], [Math.atan2, -0, -1], [Math.imul, 7, 6], [Math.max, 3, 4]];
for (var i = 0; i < pairs.length; i++) add(pairs[i][0](pairs[i][1], pairs[i][2]));
out += "" + Math.cos.length + Math.sin.name + typeof Math.tan;`,
    ],
  ])("%s", { timeout: SLOW }, async (_name, source) => {
    await agreesWithNode(source, true, runnerOptions());
  });
});

describe("#8402 — Math.random is the realm's generator", () => {
  it("answers numbers in [0, 1) that differ, evaluates and drops its arguments", { timeout: SLOW }, async () => {
    await agreesWithNode(
      `var out = "";
var r = Math.random(), s = Math.random();
out += (r >= 0 && r < 1) + "," + (s >= 0 && s < 1) + "," + (r !== s) + "," + typeof r;
var ok = true;
for (var i = 0; i < 1000; i++) { var v = Math.random(); if (!(v >= 0 && v < 1) || v === r) ok = false; }
out += "," + ok;
function extra() { out += "e"; return 1; }
var t = Math.random(extra());
out += (t >= 0 && t < 1);
var rnd = Math.random;
var w = rnd();
out += "," + (w >= 0 && w < 1) + "," + rnd.length + rnd.name + (rnd === Math.random);`,
      true,
      runnerOptions(),
    );
  });

  it("a replaced Math.random is the live method", { timeout: SLOW }, async () => {
    await agreesWithNode(
      'Math.random = function () { return 7; }; var r = Math.random(); var out = "" + r;',
      true,
      runnerOptions(),
      freshRealmOut,
    );
  });
});

describe("#8402 — a legacy library member is held, and its call through a value is the run-time abort", () => {
  it.each([
    ["cosine", 'var c = Math.cos; var out = "" + c(1);'],
    ["sine through a parameter", 'function apply(f) { return f(1); } var out = "" + apply(Math.sin);'],
  ])("%s", { timeout: SLOW }, async (_name, source) => {
    await abortsAtRunTime(source, runnerOptions());
  });
});
