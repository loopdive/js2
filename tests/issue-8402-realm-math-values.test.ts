// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8402 — Math members through a function value on the Prepared path, and Math.random. The realm calls a member
// natively when it has a numeric intrinsic (`NUMERIC_MATH_METHODS`), and `random`; another member's call makes the
// function around it the run-time abort (#7354 U).
//
// Each program computes `out` and is checked against node, with a wrong answer that must throw
// (tests/helpers/prepared-node-agreement.ts), under the test262 runner's options.
import { afterEach, describe, expect, it, vi } from "vitest";
import { MATH_METHODS_CALLED_AS_VALUES } from "../src/shared/contracts/math-methods.js";
import { NATIVE_REALM_CATALOG } from "../src/runtime/contracts/native-realm-catalog.js";
import {
  abortBodies,
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;

/** A backreference that folds characters: the engine has no code for it, so the function that holds it is refused. */
const UNSUPPORTED = String.raw`/(\u00e9)\1/iu.test("x")`;

/** Appends a number to `out`, telling -0 from +0 and naming NaN. */
const ADD = `var out = "";
function add(v) { var s = "" + v; if (v !== v) s = "NaN"; else if (v === 0) { if (1 / v > 0) s = "+0"; else s = "-0"; } out = out + s + ","; }`;

describe("#8402 — the contract's numeric methods", () => {
  it("are the realm's native Math functions, with random, hypot and sumPrecise", () => {
    const native = NATIVE_REALM_CATALOG.intrinsics.filter(
      (row) => row.id.startsWith("%Math.") && row.callable && row.callable.implementation !== "unavailable",
    );
    const called = MATH_METHODS_CALLED_AS_VALUES.map((name) => `%Math.${name}%`);
    expect(native.map((row) => row.id).sort()).toEqual(called.sort());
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

describe("#8402 — an exact member read by a key the compiler cannot see agrees with node", () => {
  // Each program is its own compile: a member one of them names would hold that member's row for the others.
  const GET = "function get(o, k) { return o[k]; } ";
  it.each([
    ["through a parameter", `${GET}var out = typeof get(Math, "ma" + "x") + typeof get(Math, ["po", "w"].join(""));`],
    ["a member only the derived list holds", `${GET}var out = typeof get(Math, "flo" + "or");`],
    ["inherited from Math", `${GET}var out = typeof get(Object.create(Math), "mi" + "n");`],
    [
      "over split names",
      'var out = "", ks = "max,min,pow".split(","); for (var i = 0; i < ks.length; i++) out += typeof Math[ks[i]] + Math[ks[i]].length;',
    ],
    ["by Reflect.get", 'var out = typeof Reflect.get(Math, "ma" + "x");'],
    ["off an alias", 'function id(x) { return x; } var m = id(Math), k = id("mi" + "n"); var out = typeof m[k];'],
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

describe("#8996 — the hyperbolic members, cbrt and the ES2015 logarithms called through a value", () => {
  it("agree with node", { timeout: SLOW }, async () => {
    await agreesWithNode(
      `var out = "", fs = [Math.sinh, Math.cosh, Math.tanh, Math.asinh, Math.acosh, Math.atanh, Math.cbrt, Math.expm1,
  Math.log10, Math.log1p, Math.log2];
for (var i = 0; i < fs.length; i++) { var f = fs[i]; out += "," + f(0.7) + ":" + f("3") + f.name + f.length; }`,
      true,
      runnerOptions(),
    );
  });
});

describe("#8402 — an unwritten member's refusal is its function's, whatever else that function holds", () => {
  it.each([
    [
      "a Box-Muller shape",
      `function gauss() { return Math.sqrt(-2 * Math.log(Math.random())) * Math.unheld(2 * Math.PI * Math.random()); }
var out = "ok" + Math.max(1, 2);`,
    ],
    [
      "two members behind a guard, Math.random elsewhere",
      `function polar(r) { var a = Math.random() * 6; return [r * Math.unheld(a), r * Math.unheld(a)]; }
function roll() { return Math.floor(Math.random() * 6) + 1; }
var r = roll(), out = ""; if (out.length > 3) polar(2); out += r >= 1 && r <= 6 && Math.random() !== Math.random();`,
    ],
    [
      "a function expression held by an object",
      `var o = { jitter: function (x) { return Math.unheld(x) * Math.random(); }, id: function (x) { return x; } };
var out = "" + o.id(4);`,
    ],
    [
      "a closure of a function that runs",
      "function u() { return function () { return Math.random() + Math.unheld(1); }; } var f = u(); var out = typeof f;",
    ],
    ["a generator", 'function* u(x) { yield Math.unheld(x) + Math.random(); } var out = "ok" + u.length;'],
    ["such a member alone", 'function u(x) { return Math.unheld(x); } var out = "ok";'],
    [
      "an aliased Math, a computed key and apply",
      `function u(x, k) { var a = Math; return Math.unheld(x) + a.floor(x) + Math[k](x) + Math.pow.apply(Math, [x, 2]) + Math.random(); }
var out = "ok" + u.length;`,
    ],
    [
      "not the caller's a small helper is inlined into",
      `function c(x) { return Math.unheld(x) + Math.random(); } function g(f) { if (f) return c(1); return 2; }
var out = "" + g(false);`,
    ],
  ])("%s", { timeout: SLOW }, async (_name, source) => {
    await agreesWithNode(source, true, runnerOptions());
  });

  it("ends the program in that function when it is called, and names it", { timeout: SLOW }, async () => {
    const source = `function u(x) { return ${UNSUPPORTED} + Math.random(); } var out = ''; u(1);`;
    expect(await abortsAtRunTime(source, runnerOptions())).toBe("u");
    expect(await abortBodies(source, runnerOptions())).toEqual([expect.stringMatching(/^u: .*RegExp literal/)]);
  });
});

describe("#8402 — a refusal belongs to the innermost function a lifted body is written in", () => {
  /** No member of Math: the call throws. */
  const HELD = "Math.unheld(1) + Math.random()";
  const GENERATOR = `function* () { yield ${HELD}; }`;
  /** An object whose `j` holds `body` and is not called. */
  const unrun = (body: string) =>
    `var o = { j: function (x) { ${body} }, id: function (v) { return v; } }; var out = "" + o.id(4);`;

  // The generator's body is a function lifted out of the one that makes it: the generator aborts, not its maker.
  it.each([
    ["top-level code", `var g = ${GENERATOR}; var out = typeof g;`],
    ["a function expression", unrun("return [(function* () { yield Math.unheld(1); })().next(), Math.random()];")],
    ["a declaration", `function mk() { return ${GENERATOR}; } var g = mk(); var out = typeof g + g.length;`],
    [
      "a nested declaration",
      `function u() { function v() { return ${GENERATOR}; } return v(); } var out = typeof u();`,
    ],
    ["an arrow", `var mk = () => ${GENERATOR}; var out = typeof mk();`],
    ["an object method", `var o = { m() { return ${GENERATOR}; } }; var out = typeof o.m();`],
    ["a getter", `var o = { get m() { return ${GENERATOR}; } }; var out = typeof o.m;`],
    ["a setter", `var kept; var o = { set m(v) { kept = ${GENERATOR}; } }; o.m = 1; var out = typeof kept;`],
    ["a class method", `class A { m() { return ${GENERATOR}; } } var out = typeof new A().m();`],
    ["a default parameter", `function u(f = ${GENERATOR}) { return typeof f; } var out = u();`],
  ])("a generator expression made by %s", { timeout: SLOW }, async (_name, source) => {
    await agreesWithNode(source, true, runnerOptions());
  });

  it("a generator's body refused when its values are legalized", { timeout: SLOW }, async () => {
    await agreesWithNode(`var g = function* () { yield () => ${HELD}; }; var out = typeof g;`, true, runnerOptions());
  });

  // These bodies have a declaration of their own, under the function expression that owns their refusal.
  it.each([
    ["an arrow", unrun(`return () => ${HELD};`)],
    ["an async arrow", unrun(`return async () => ${HELD};`)],
    ["an async function expression", unrun(`return async function () { return ${HELD}; };`)],
    ["a nested declaration", unrun(`function h() { return ${HELD}; } return h;`)],
    ["a nested generator declaration", unrun(`function* g() { yield ${HELD}; } return g;`)],
    ["a method and a generator method", unrun(`return { m() { return ${HELD}; }, *g() { yield ${HELD}; } };`)],
    ["accessors", unrun(`return { get a() { return ${HELD}; }, set a(v) { x = ${HELD}; } };`)],
    ["a default parameter", `var f = function (x = ${HELD}) { return x; }; var out = typeof f + f.length;`],
  ])("%s", { timeout: SLOW }, async (_name, source) => {
    await agreesWithNode(source, true, runnerOptions());
  });

  it("the abort bodies name the generator expression, not its maker", { timeout: SLOW }, async () => {
    const source = `function mk() { return function* () { yield ${UNSUPPORTED}; }; } var out = ''; mk()();`;
    expect(await abortsAtRunTime(source, runnerOptions())).toBe("mk__closure_0");
    expect(await abortBodies(source, runnerOptions())).toEqual([
      expect.stringMatching(/^mk__closure_0: .*RegExp literal/),
    ]);
  });
});

describe("#8402 — a generator expression of a literal dynamic source agrees with node", () => {
  // Its frame's rows belong to the source that holds the generator, not to the program's entry source.
  it.each([
    [
      "made by an indirect eval, with Math.random()",
      'var g = (0, eval)("(function* (x) { yield Math.random(); })"); var out = typeof g;',
    ],
    [
      "made by a new Function and run",
      `var make = new Function("return function* (x) { yield Math.random(); yield x; }"), i = make()(4);
var r = i.next().value; var out = (r >= 0 && r < 1) + "," + i.next().value + i.next().done;`,
    ],
    [
      "beside one of another eval and one of the program",
      `function* p() { yield 7; }
var g = eval("(function* () { yield 1; })"), h = eval("(function* () { yield* [2, 3]; })"), out = "";
for (var v of g()) out += v; for (var w of h()) out += w; for (var z of p()) out += z;`,
    ],
  ])("%s", { timeout: SLOW }, async (_name, source) => {
    await agreesWithNode(source, true, runnerOptions());
  });
});
