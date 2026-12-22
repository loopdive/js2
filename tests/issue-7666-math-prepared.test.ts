// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7666 — the Math library on the Prepared path. A member whose body is a library function that agrees with node
// (exp, log, pow, round, sign; atan, atan2, asin, acos since #7895; sin, cos, tan since #7896) compiles and agrees with node: its arguments are
// evaluated, then converted (ToNumber), as in #7564's call arm. A member still on a legacy formula is refused. Replaced members use
// the live method; a missing argument reads undefined and an extra one is evaluated and dropped
// (#7883).
//
// Each program computes `out` and is checked against node, with a wrong answer that must throw
// (tests/helpers/prepared-node-agreement.ts), under the test262 runner's options.
import { afterEach, describe, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;

/** Appends a number to `out`, telling -0 from +0 and naming NaN. */
const ADD = `var out = "";
function add(v) { var s = "" + v; if (v !== v) s = "NaN"; else if (v === 0) { if (1 / v > 0) s = "+0"; else s = "-0"; } out = out + s + ","; }`;

const MEMBERS = ["exp", "log", "round", "sign", "atan", "asin", "acos", "sin", "cos", "tan"];
const INPUTS = [
  "0|-0|1|-1|0.5|-0.5|1.5|2.5|-2.5|0.49999999999999994|709.782712893384|-745.2|1e-300",
  "1e300|1/0|-1/0|0/0|2.718281828459045|10|0.1|123.456|4503599627370495.5|5e-324|1e22|-1.7976931348623157e308|0.3795886692168704|37.26419|-3.999999",
];
/** One `add` per member for each input. */
const calls = (inputs: string) =>
  inputs
    .split("|")
    .map((value) => `x = ${value}; ${MEMBERS.map((member) => `add(Math.${member}(x));`).join(" ")}`)
    .join("\n");

/** Input pairs for the binary members: special values, both signs of zero and infinity, and the reference's limits. */
const PAIRS =
  "2,0.5|10,-2|1.5,2.5|-2,3|-2,0.5|0,0|0/0,0|2,1024|2,-1075|0.1,3|1/0,-1|-1/0,2|-0,-1|1,0/0|-1,1/0|3,40|0.5,1074|7,-0";

const PROGRAMS: readonly (readonly [string, string])[] = [
  [
    "saved atan2 converts y then x, ignores extra operands and preserves signed zero",
    `${ADD}
var angle = Math.atan2;
var trace = "";
var y = {valueOf: function () { trace += "y"; return -0; }};
var x = {valueOf: function () { trace += "x"; return 1; }};
add(angle(y, x, (trace += "arg", y)));
add(angle(1));
add(angle(-0, -1));
out += trace;`,
  ],
  [
    "exact trigonometric inputs retain signed zeros and evaluate extras once",
    `${ADD}
var n = 0;
add(Math.sin(-0, n++)); add(Math.sin(+0)); add(Math.cos(-0)); add(Math.cos(0));
add(Math.tan(-0)); add(Math.tan(0)); add(Math.sin(NaN)); add(Math.cos(-Infinity));
add(Math.tan(Infinity)); add(Math.sin()); add(Math.cos()); add(Math.tan()); add(n);`,
  ],
  [
    "unary boundaries preserve signs, domains and trailing argument evaluation",
    `${ADD}
var n = 0;
add(Math.asinh(-0, n++)); add(Math.sinh(-Infinity)); add(Math.cosh(-0)); add(Math.cosh(Number.NEGATIVE_INFINITY));
add(Math.cbrt(-0)); add(Math.tanh(-Infinity)); add(Math.tanh(-0)); add(Math.expm1(-Infinity));
add(Math.acosh(1)); add(Math.acosh(0.9)); add(Math.atanh(-1)); add(Math.atanh(+1)); add(Math.atanh(1.1));
add(Math.log1p(-1)); add(Math.log1p(-0)); add(Math.log1p(Number.POSITIVE_INFINITY)); add(Math.sinh()); add(n);`,
  ],
  ...INPUTS.map(
    (inputs, index) => [`the members on inputs, part ${index + 1}`, `${ADD}\nvar x;\n${calls(inputs)}`] as const,
  ),
  ...(["pow", "atan2"] as const).map(
    (member) =>
      [
        `${member} on input pairs`,
        `${ADD}
var a, b;
${PAIRS.split("|")
  .map((pair) => `a = ${pair.split(",")[0]}; b = ${pair.split(",")[1]}; add(Math.${member}(a, b));`)
  .join("\n")}
add(Math.${member}("3", { valueOf: function () { return 2; } })); add(Math.${member}(null, true));`,
      ] as const,
  ),
  [
    "a missing argument reads undefined, an extra one is evaluated and dropped (#7883)",
    `${ADD}
var n = 0;
add(Math.exp()); add(Math.log()); add(Math.pow(2)); add(Math.atan2(1)); add(Math.exp(1, n++)); add(Math.pow(2, 3, n++)); add(n);
var o = { valueOf: function () { out = out + "v"; return 1; } };
function extra() { out = out + "f"; }
add(Math.exp(o, extra()));`,
  ],
  [
    "non-number arguments convert",
    `${ADD}
var u;
add(Math.exp(null)); add(Math.exp("1")); add(Math.log("")); add(Math.log(" 7 ")); add(Math.round("2.5")); add(Math.round("x"));
add(Math.sign(true)); add(Math.sign(false)); add(Math.exp(u)); add(Math.sign(u)); add(Math.round(null)); add(Math.sign("-0"));
add(Math.exp({ valueOf: function () { return 2; } })); add(Math.log({ toString: function () { return "3"; } }));
add(Math.round({ valueOf: function () { return -0.4; } }));`,
  ],
  [
    "an argument is evaluated, then converted, once",
    `var out = "";
var a = { valueOf: function () { out = out + "a"; return 1; } };
function ea() { out = out + "A"; return a; }
var r = Math.exp(ea()) + Math.sign(ea()) + Math.round(ea()) + Math.log(ea());
out = out + r;`,
  ],
  [
    "a call whose result is unused still evaluates and converts its argument",
    `var out = "";
var a = { valueOf: function () { out = out + "v"; return 1; } };
function f() { out = out + "f"; return 2; }
Math.exp(f()); Math.log(a); Math.round(f()); Math.sign(a);
out = out + "end";`,
  ],
  [
    "a throwing conversion stops the call",
    `var out = "";
var bad = { valueOf: function () { throw 7; } };
try { Math.exp(bad); } catch (e) { out = out + "caught" + e; }
try { out = out + Math.log(bad); } catch (e) { out = out + "caught" + e; }`,
  ],
  [
    "a function's untyped parameters convert",
    `function f(a) { return Math.exp(a); }
function g(a) { return Math.log(a) + Math.round(a) + Math.sign(a); }
var out = "" + f(1) + "," + f("2") + "," + f(null) + "," + g(7.5) + "," + g({ valueOf: function () { return 3; } }) + "," + f(true);`,
  ],
  [
    "library members beside the remainder",
    `var out = "" + Math.exp(2) % 3 + "," + Math.round(7.5 % 2) + "," + Math.log(Math.exp(1)) + "," + Math.exp(Math.log(5));`,
  ],
];

describe("#7666 — Math library members on the Prepared path agree with node", () => {
  for (const [title, source] of PROGRAMS)
    it(title, { timeout: SLOW }, async () => agreesWithNode(source, true, runnerOptions()));
});

it("reads the current Math.pow and shares exponentiation with the detached builtin", { timeout: SLOW }, async () => {
  await agreesWithNode(
    `
    var out = typeof Math;
    var m = Math;
    out += Object.prototype.toString.call(m);
    var builtin = m.pow;
    function base() {
      m.pow = function () { return 7; };
      out = out + "A";
      return { valueOf: function () { out += "a"; return 2; } };
    }
    function power() { out = out + "B"; return 3; }
    var before = Math.pow(base(), power());
    var after = Math.pow(2, 3);
    var detached = builtin("3", 2);
    var missing = builtin(2);
    out = out + ":" + before + ":" + after + ":" + detached + ":" + (missing !== missing);`,
    false,
    runnerOptions(),
  );
});

describe("#7666 — what the library does not answer exactly is refused", () => {
  it.each([
    ["Math.log10 (a legacy formula)", "var r = Math.log10(2);"],
    ["a shadowed infinity", "function f(Infinity) { return Math.sinh(Infinity); } var r = f(1);"],
    ["interior sinh", "var r = Math.sinh(1);"],
    [
      "shadowed Number",
      "function f(Number) { return Math.sinh(Number.POSITIVE_INFINITY); } var r = f({ POSITIVE_INFINITY: 1 });",
    ],
    ["Math.cbrt", "var r = Math.cbrt(2);"],
    ["a legacy member beside an exact one", "var r = Math.exp(1) + Math.cosh(1);"],
  ])("%s", { timeout: SLOW }, async (_name, source) => {
    await refusal(source, runnerOptions());
  });
});

describe("#7666 — replaced Math members use the current callable", () => {
  it.each([
    [
      "a detached logarithm converts one operand after evaluating extras",
      'var log = Math.log; var r = ""; var x = {valueOf: function () { r += "v"; return 1; }}; function extra() { r += "e"; } var y = log(x, extra()); r += y + ":" + log();',
    ],
    ["a replaced hyperbolic method", "Math.cosh = function () { return 7; }; var r = Math.cosh(0);"],
    ["a replaced sine at zero", "Math.sin = function () { return 7; }; var r = Math.sin(0);"],
    ["a replaced member", "Math.exp = function () { return 7; }; var r = Math.exp(1);"],
    ["a member replaced through an alias", "var M = Math; M.exp = function () { return 7; }; var r = Math.exp(1);"],
    [
      "a member replaced under a computed key",
      'var k = "exp"; Math[k] = function () { return 7; }; var r = Math.exp(1);',
    ],
    [
      "a member replaced by Object.defineProperty",
      'Object.defineProperty(Math, "exp", { value: function () { return 7; } }); var r = Math.exp(1);',
    ],
    [
      "a member replaced after its first call",
      "function later() { Math.log = function () { return 7; }; } var r = Math.log(10); later(); r = r + Math.log(10);",
    ],
  ])("%s", { timeout: SLOW }, async (_name, source) => {
    await agreesWithNode(source + ' var out = "" + r;', true, runnerOptions(), freshRealmOut);
  });
});
