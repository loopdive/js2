// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7564 — `Math.*` calls on the Prepared path. The members the backend emits in place (abs, floor, ceil, sqrt, trunc,
// fround, max, min, clz32, imul) compile and agree with node, -0 and NaN included; their arguments are evaluated, then
// converted in order (ToNumber), as node does. `Math.pow` and `**` are the library's pow (#7665), which agrees with
// node. The members still on a legacy formula (the trigonometric ones, …), Math.random, other arities, the constants
// and `Math` as a value stay refused: the legacy bodies differ from node's results, and the rest has no Prepared
// lowering yet. (#7666 admits the library members that agree with node: tests/issue-7666-math-prepared.test.ts.)
//
// Each program computes `out` and is checked against node, with a wrong answer that must throw
// (tests/helpers/prepared-node-agreement.ts), under the test262 runner's options.
import { afterEach, describe, it, vi } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  refusal,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;

/** Appends a number to `out`, telling -0 from +0 and naming NaN. */
const ADD = `var out = "";
function add(v) { var s = "" + v; if (v !== v) s = "NaN"; else if (v === 0) { if (1 / v > 0) s = "+0"; else s = "-0"; } out = out + s + ","; }`;

const UNARY = ["abs", "floor", "ceil", "sqrt", "trunc", "fround", "clz32"];
const UNARY_INPUTS =
  "0|-0|1|-1|0.5|-0.5|1.5|-1.5|-2.5|0.49999999999999994|4503599627370495.5|1e300|-1e-300|1/0|-1/0|0/0|2147483648|-4294967295|3.7";
const BINARY = ["max", "min", "imul"];
const BINARY_INPUTS = "0,-0|-0,0|-0,-0|1,0/0|0/0,1|1,2|-1,-2|1/0,-1/0|4294967295,5|2147483648,2|3.7,-2.2";
/** For each input row, its values assigned to `vars`, then one `add` per member called on them. */
const calls = (members: readonly string[], inputs: string, vars: readonly string[]) =>
  inputs
    .split("|")
    .map((row) => {
      const values = row.split(",");
      const assigned = vars.map((name, index) => `${name} = ${values[index]};`).join(" ");
      return `${assigned} ${members.map((m) => `add(Math.${m}(${vars.join(", ")}));`).join(" ")}`;
    })
    .join("\n");

const PROGRAMS: readonly (readonly [string, string])[] = [
  [
    "variadic extrema",
    `${ADD}
add(Math.max()); add(Math.min()); add(Math.min("-0")); add(Math.max(-0,-0,0)); add(Math.min(0,0,-0));
add(Math.max(1,6,3,2)); add(Math.min(1,6,-3,2)); add(Math.max(1,NaN,3));`,
  ],
  [
    "variadic evaluation and conversion order",
    `var out="";
function arg(n){out=out+n;return {valueOf:function(){out=out+n;return n;}};}
Math.max(arg("a"),arg("b"),arg("c"));`,
  ],
  ["unary members on edge inputs", `${ADD}\nvar x;\n${calls(UNARY, UNARY_INPUTS, ["x"])}`],
  ["binary members on edge inputs", `${ADD}\nvar a, b;\n${calls(BINARY, BINARY_INPUTS, ["a", "b"])}`],
  [
    "non-number arguments convert",
    `${ADD}
var u;
add(Math.abs(null)); add(Math.abs("-2")); add(Math.abs("")); add(Math.abs(" 7 ")); add(Math.abs("x")); add(Math.abs(true));
add(Math.abs(u)); add(Math.floor("-0")); add(Math.ceil("-0.5")); add(Math.max("3", 2)); add(Math.min(null, -0));
add(Math.max(u, 1)); add(Math.max({ valueOf: function () { return 9; } }, 1));
add(Math.trunc({ toString: function () { return "-3.5"; } })); add(Math.imul("3", true)); add(Math.clz32(null));`,
  ],
  [
    "every argument is evaluated before any is converted",
    `var out = "";
var a = { valueOf: function () { out = out + "a"; return 1; } };
var b = { valueOf: function () { out = out + "b"; return 2; } };
function ea() { out = out + "A"; return a; }
function eb() { out = out + "B"; return b; }
out = out + Math.max(ea(), eb()) + Math.min(eb(), ea());`,
  ],
  [
    "a function's untyped parameters convert",
    `function f(a, b) { return Math.max(a, b); }
var r = f(-0, 0);
var out = "" + 1 / r + "," + f("3", null) + "," + f({ valueOf: function () { return 9; } }, 1) + "," + f(true, 0 / 0);`,
  ],
  [
    "a throwing conversion stops the call",
    `var out = "";
var bad = { valueOf: function () { throw 7; } };
var seen = { valueOf: function () { out = out + "s"; return 1; } };
try { Math.max(bad, seen); } catch (e) { out = out + "caught" + e; }`,
  ],
  [
    "Math.pow and ** (ES5 15.8.2.13 special values included)",
    `${ADD}
var x = 2;
add(Math.pow(2, 10)); add(x ** 10); add(Math.pow(2, 32) - 1);
x = 9; add(x ** 0.5); x = 2; add(x ** 0.5); x **= 2; add(x); x **= -0.5; add(x);
add(Math.pow(2, 0 / 0)); add(Math.pow(0 / 0, 0)); add(Math.pow(-1 / 0, 3)); add(Math.pow(-0, -3)); add(Math.pow(-0, 3));
add(Math.pow(1, 1 / 0)); add(Math.pow(-8, 1 / 3));`,
  ],
];

describe("#7564 — Math calls on the Prepared path agree with node", () => {
  for (const [title, source] of PROGRAMS)
    it(title, { timeout: SLOW }, async () => agreesWithNode(source, true, runnerOptions()));
});

describe("Math extrema as native function objects", () => {
  it("keeps descriptors and saved identities after an overwrite", { timeout: SLOW }, async () => {
    await agreesWithNode(
      `var max = Math.max, min = Math.min;
var a = Object.getOwnPropertyDescriptor(Math, "max");
var b = Object.getOwnPropertyDescriptor(Math, "min");
var out = max.name + min.name + max.length + min.length + ":" + String(max !== min)
  + ":" + String(a.value === max) + a.writable + a.enumerable + a.configurable
  + ":" + String(b.value === min) + b.writable + b.enumerable + b.configurable;
Math.max = function () { return 42; }; Math.min = function () { return 43; };
out += ":" + Math.max(3, 9) + Math.min(3, 9) + max(3, 9, 7) + min(3, 9, 7);`,
      true,
      runnerOptions(),
      freshRealmOut,
    );
  });

  it("coerces every retained argument in order and preserves extrema edge values", { timeout: SLOW }, async () => {
    await agreesWithNode(
      `${ADD}
var min = Math.min, max = Math.max;
add(min()); add(max()); add(min(0, -0)); add(max(-0, 0)); add(max("-0"));
add(max(1, 2, 3, 4, 5, 6)); add(min.apply(null, [6, 5, 4, 3, 2, 1])); add(max.call({}, -5, -2, -3));
function arg(tag, value) { out += tag; return {valueOf: function () { out += tag; return value; }}; }
add(max(arg("a", 1), arg("b", NaN), arg("c", 3), arg("d", 4)));`,
      true,
      runnerOptions(),
    );
  });

  it("still withholds an unmodelled Math member", { timeout: SLOW }, () =>
    abortsAtRunTime("var keep = Math.max; var out = typeof Math.sin;", runnerOptions()),
  );
});

describe("#7564 — Math members without a node-exact Prepared lowering refuse", () => {
  it.each([
    ["Math.sin (a legacy formula)", "var r = Math.sin(1);"],
    ["Math.atan2 (a legacy formula)", "var r = Math.atan2(1, 2);"],
    ["Math.random", "var r = Math.random();"],
    ["a constant", "var r = Math.PI;"],
    ["Math as a value", "var m = Math; var r = m.abs(-1);"],
  ])("%s", { timeout: SLOW }, async (_name, source) => {
    await refusal(source, runnerOptions());
  });
});
