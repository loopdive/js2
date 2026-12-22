// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8511) A read whose key the compiler does not know (`o[k()]`) may write a built-in's member, so `Math.floor(x)`
 * beside one reads the realm's `Math` and calls what it finds. The realm answers the Math methods this path writes; a
 * built-in the program cannot call that way ends in an abort with a name (#8501).
 */
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { MATH_EXTREMA_NAMES } from "../src/shared/contracts/math-extrema.js";
import {
  MATH_METHOD_LENGTHS,
  NUMERIC_MATH_METHODS,
  WRITTEN_FIXED_MATH_METHODS,
} from "../src/shared/contracts/math-methods.js";
import { EXACT_MATH_LIBRARY, mathLibraryMember } from "../src/stdlib/math/index.js";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  runnerOptions,
  runPrepared,
  yieldToRpc,
} from "./helpers/prepared-node-agreement.js";

vi.setConfig({ testTimeout: 240_000 });
afterEach(yieldToRpc);
afterAll(() => vi.restoreAllMocks());

const UNKNOWN_KEY = `var o = { p: 1, q: 2 }, k = function () { return "p"; }; o[k()];\n`;
const ABORT = "__call_of_a_builtin_this_program_cannot_call_through_a_value";

describe("#8511 a built-in called beside a read with an unknown key", () => {
  it("calls Math.floor in a loop beside the read", () =>
    agreesWithNode(`var g = function (v) { return v; }; g(1);
var a = ["p", "q"], o = { p: 1, q: 2 }, out = "";
for (var i = 0; i < 2; i++) { out += Math.floor(i + 0.5) + ":" + o[a[i]] + ";"; }`));

  it("calls every Math method this path writes, with each kind of number", () =>
    agreesWithNode(`${UNKNOWN_KEY}var out = "", xs = [0.3, -0.5, -0, 2.5, 1e10, NaN, -Infinity];
for (var i = 0; i < xs.length; i++) {
  var x = xs[i];
  var ys = [Math.abs(x), Math.sqrt(x), Math.floor(x), Math.fround(x), Math.ceil(x), Math.clz32(x), Math.imul(x, 3),
    Math.trunc(x), Math.asin(x), Math.acos(x), Math.atan(x), Math.round(x), Math.sign(x), Math.exp(x), Math.log(x),
    Math.pow(x, 2), Math.atan2(x, 2), Math.min(x, 1), Math.max(x, 1)];
  for (var j = 0; j < ys.length; j++) out += (ys[j] === 0 && 1 / ys[j] < 0 ? "-0" : ys[j]) + " ";
}`));

  it("evaluates every argument and converts the parameters only, a missing one to NaN", () =>
    agreesWithNode(
      `${UNKNOWN_KEY}var out = "";
var a = { valueOf: function () { out += "a"; return 1.5; } }, b = { valueOf: function () { out += "b"; return 2; } };
out += Math.floor(a, (out += "x", b)) + ";" + (Math.atan2(a, b) > 0) + ";" + Math.floor() + ";" + Math.imul(3)
  + ";" + Math.ceil("2.5");`,
      true,
      runnerOptions(),
    ));

  it("calls a method through a value", () =>
    agreesWithNode(`${UNKNOWN_KEY}var apply = function (f, x) { return f(x); };
var out = apply(Math.floor, 2.5) + ";" + [4, 9].map(Math.sqrt).join();`));

  it("calls a replacement a getter installs in the loop", () =>
    agreesWithNode(
      `var out = "", names = ["p", "q", "p"], o = { p: 1, get q() { Math.floor = function (v) { return "mine" + v; }; return 2; } };
for (var i = 0; i < 3; i++) { out += Math.floor(i + 0.5) + ":" + o[names[i]] + ";"; }`,
      true,
      runnerOptions(),
      freshRealmOut,
    ));

  it("still compiles a program that only holds a method this path cannot write", async () =>
    expect(await runPrepared(`${UNKNOWN_KEY}var f = Math.asinh; if (typeof f !== "function") throw 1; k(f);`)).toBe(
      "returned",
    ));

  it.each(["Math.log2(8)", "Math.random()", "Math.hypot(3, 4)"])(
    "aborts by name where this path cannot write the method: %s",
    async (call) => expect(await abortsAtRunTime(`${UNKNOWN_KEY}${call};`)).toBe(ABORT),
  );

  // A limit (#8543): a call through a value answers the built-ins whose names the source spells.
  it.each([
    ["called at once", `Math["flo" + "or"](1.5);`],
    ["passed on", `[1.5].map(Math["ce" + "il"]);`],
  ])("aborts by name where the source does not spell the method's name: %s", async (_, call) =>
    expect(await abortsAtRunTime(`${UNKNOWN_KEY}${call}`)).toBe(ABORT),
  );

  it("calls JSON.stringify beside the read", () =>
    agreesWithNode(`${UNKNOWN_KEY}var out = JSON.stringify([1, { a: "b" }]);`));

  it("calls such a method where the source spells its name elsewhere", () =>
    agreesWithNode(`${UNKNOWN_KEY}var h = Math.floor; var out = "" + Math["flo" + "or"](1.5);`));

  it("marks as exact the Math plans whose body is in the exact library", () => {
    const marked = Object.entries(NUMERIC_MATH_METHODS).flatMap(([name, plan]) => ("library" in plan ? [name] : []));
    const exact = EXACT_MATH_LIBRARY.flatMap((fn) => mathLibraryMember(fn) ?? []);
    expect(marked.sort()).toEqual(exact.sort());
  });

  it("leaves out the Math methods without a form this path can write", () => {
    const answered: readonly string[] = [...WRITTEN_FIXED_MATH_METHODS, ...MATH_EXTREMA_NAMES];
    const without = Object.keys(MATH_METHOD_LENGTHS).filter((name) => !answered.includes(name));
    expect(without.sort().join(" ")).toBe(
      "acosh asinh atanh cbrt cos cosh expm1 f16round hypot log10 log1p log2 random sin sinh sumPrecise tan tanh",
    );
  });
});

describe("#8501 the dispatcher's arm for a built-in", () => {
  it.each([
    ["an Array method with a callback", `var k = function (x) { return x; }; [1].findLast(k);`],
    ["another one", `var k = function (x) { return [x]; }; [1].flatMap(k);`],
  ])("is an abort with a name: %s", async (_, source) => expect(await abortsAtRunTime(source)).toBe(ABORT));
});
