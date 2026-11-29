// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7676 — `Math` as a realm object on the Prepared path. Where a program cannot prove a `Math` member unchanged (it
// holds `Object.defineProperty` as a value, lets `Math` escape, or writes the member), `Math` is the realm's object and
// a call reads the member at run time: the built-in while the member is it, the replacement after a write, a
// TypeError for a value that is not callable.
//
// Each program computes `out` and is checked against node in a fresh realm (the programs write built-ins), with a
// wrong answer that must throw (tests/helpers/prepared-node-agreement.ts), under the test262 runner's options.
import { afterEach, describe, it, vi } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  refusal,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";
import { runInNewContext } from "node:vm";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;

/** Appends a number to `out`, telling -0 from +0 and naming NaN. */
const ADD = `var out = "";
function add(v) { var s = "" + v; if (v !== v) s = "NaN"; else if (v === 0) { if (1 / v > 0) s = "+0"; else s = "-0"; } out = out + s + ","; }`;

const PROGRAMS: readonly (readonly [string, string])[] = [
  [
    "the harness shape: a held Object.defineProperty, then members by name",
    `var __defineProperty = Object.defineProperty;
var nonIndexNumericPropertyName = Math.pow(2, 32) - 1;
${ADD}
add(nonIndexNumericPropertyName); add(Math.abs(-0)); add(Math.floor(-0.5)); add(Math.ceil(-0.5)); add(Math.round(-2.5));
add(Math.sqrt(-0)); add(Math.sign(-0)); add(Math.min(0, -0)); add(Math.max(-0, 0)); add(Math.exp(1)); add(Math.log(Math.E));
add(Math.imul(3, 4)); add(Math.PI); add(Math.pow(-0, 3));`,
  ],
  [
    "arguments are evaluated, then converted in order; a missing one is NaN; max and min read every one",
    `var d = Object.defineProperty;
${ADD}
var log = "";
var a = { valueOf: function () { log += "a"; return 2; } }, b2 = { valueOf: function () { log += "b"; return 3; } };
function side() { log += "s"; return 9; }
var u;
add(Math.pow(a, b2)); add(Math.pow(2)); add(Math.pow(2, 3, side())); add(Math.exp("1")); add(Math.abs(null)); add(Math.abs(u));
add(Math.max()); add(Math.min()); add(Math.max(1, "5", 3)); add(Math.min(0, -0, 0)); add(Math.min(1, a, 0 / 0, b2));
try { Math.max(a, { valueOf: function () { throw 8; } }, b2); } catch (e) { out += "c" + e; }
out += log;`,
  ],
  [
    "a member is a function value (identity, typeof, length, name, calls through values); Math has no [[Call]]",
    `var out = "";
var p = Math.pow;
out += p(2, 3) + "," + Math.pow.length + "," + Math.pow.name + "," + Math.max.length + "," + Math.abs.length + "," + Math.abs.name;
out += "," + p.call(null, 2, 5) + "," + (p === Math.pow) + "," + (Math.abs !== Math.pow) + "," + typeof Math.pow + "," + typeof p;
var m = Math;
out += "," + m.pow(2, 4) + "," + (m === Math) + "," + typeof m + "," + (0, Math.pow)(2, 2) + "," + p(2) + "," + p("3", "2");
var fl = Math.floor;
out += "," + fl(2.7) + (1 / fl(-0) < 0);
try { Math(); out += "no"; } catch (e) { out += (e instanceof TypeError); }
try { new Math(); out += "no"; } catch (e) { out += (e instanceof TypeError); }
var o = { pow: function () { return "o"; }, f: Math.sqrt };
function powOf(m, a, b) { return m.pow(a, b); }
out += o.pow(1, 2) + o.f(16) + powOf(Math, 2, 5) + "," + Math["pow"](2, 2) + "," + powOf(o, 2, 5);`,
  ],
  [
    "Math is an ordinary object: descriptors, own-property queries, its tag, constants that cannot change",
    `var out = "";
var dp = Object.getOwnPropertyDescriptor(Math, "pow");
out += (dp.value === Math.pow) + "," + dp.writable + "," + dp.enumerable + "," + dp.configurable;
var dpi = Object.getOwnPropertyDescriptor(Math, "PI");
out += "," + dpi.value + "," + dpi.writable + "," + dpi.enumerable + "," + dpi.configurable;
out += "," + Math.hasOwnProperty("pow") + Math.hasOwnProperty("PI") + Math.hasOwnProperty("nope");
out += "," + Math.propertyIsEnumerable("pow") + "," + Object.prototype.toString.call(Math) + "," + Math;
var n = 0; for (var k in Math) n++;
out += "," + n + "," + typeof Math.nope + "," + typeof Math + "," + (Math instanceof Object);
Math.PI = 3; out += "," + Math.PI + "," + (delete Math.PI) + "," + Math.PI;
Math.x = 5; out += "," + Math.x + "," + (delete Math.x) + "," + typeof Math.x;
out += "," + (Object.getOwnPropertyDescriptor(Math, "nope") === undefined) + "," + Math.E + Math.SQRT2 + Math.LN2 + Math.LN10 + Math.LOG2E + Math.LOG10E + Math.SQRT1_2;`,
  ],
  [
    "a member replaced inside a later-called function, through an alias, and through a held defineProperty",
    `var __defineProperty = Object.defineProperty;
var out = "";
function f(x) { return Math.floor(x); }
function later() { Math.floor = function (x) { return "L" + x; }; }
out += f(1.5); later(); out += f(1.5);
var M = Math; M.ceil = function () { return "A"; }; out += Math.ceil(0.5);
out += Math.pow(2, 3);
__defineProperty(Math, "pow", { value: function (a, b) { return "D" + a + b; } });
out += Math.pow(2, 3);
Object.defineProperty(Math, "exp", { get: function () { return function () { return "g"; }; }, configurable: true });
out += Math.exp(1) + Math.abs(-1) + Math.round(0.5);`,
  ],
  [
    "strict code: a replacement is called with Math as this; a constant's write and delete throw",
    `"use strict";
var out = "";
out += Math.pow(2, 3);
Math.pow = function (a, b, c) { return "S" + (this === Math) + a + b + c; };
out += Math.pow(2, 3, 4);
try { Math.PI = 3; out += "no"; } catch (e) { out += (e instanceof TypeError); }
try { delete Math.PI; out += "no"; } catch (e) { out += (e instanceof TypeError); }
out += Math.PI;
delete Math.exp;
try { Math.exp(1); out += "no"; } catch (e) { out += (e instanceof TypeError); }
out += typeof Math.exp;`,
  ],
  [
    "a value that is not callable throws TypeError; the built-in restored is the built-in again",
    `var out = "";
var orig = Math.pow;
Math.pow = 5;
try { Math.pow(1, 2); out += "no"; } catch (e) { out += (e instanceof TypeError); }
out += Math.pow;
Math.abs = undefined;
try { Math.abs(1); out += "no"; } catch (e) { out += (e instanceof TypeError); }
Math.floor = null;
try { Math.floor(1); out += "no"; } catch (e) { out += (e instanceof TypeError); }
delete Math.ceil;
try { Math.ceil(1); out += "no"; } catch (e) { out += (e instanceof TypeError); }
Math.pow = orig; out += Math.pow(2, 3);
Math.max = function (a, b, c, d) { return (this === Math) + ":" + a + b + c + d; };
out += Math.max(1, 2, 3, 4);
Math.max = orig; out += Math.max(2, 5) + (Math.max === Math.pow);
Math.min = Math.sqrt; out += Math.min(49, 1) + Math.round(1.5);`,
  ],
  [
    "a value property off the unchanged Math is its constant",
    `var out = "" + Math.PI + "," + Math.E + "," + Math.SQRT2;`,
  ],
];

describe("#7676 — Math where a member is not proven the built-in's agrees with node", () => {
  for (const [title, source] of PROGRAMS)
    it(title, { timeout: SLOW }, async () => agreesWithNode(source, true, runnerOptions(), freshRealmOut));
});

describe("#7676 — what the realm's Math does not answer is refused or aborts", () => {
  it.each([
    ["a member on a legacy formula, off Math as a value", "var M = Math; var r = M.sin(1);"],
    [
      "a member on a legacy formula, beside a held defineProperty",
      "var d = Object.defineProperty; var r = Math.atan2(1, 2);",
    ],
    ["a member read under a computed key", 'var k = "pow"; var M = Math; var r = M[k](2, 3);'],
    [
      "a member replaced under a computed key",
      'var k = "exp"; Math[k] = function () { return 7; }; var r = Math.exp(1);',
    ],
    ["a script var named Math", "var Math; var r = Math.abs(1);"],
  ])("refuses %s", { timeout: SLOW }, async (_name, source) => {
    await refusal(source, runnerOptions());
  });

  it("aborts Math.max called off an argument vector", { timeout: SLOW }, async () => {
    await abortsAtRunTime(
      "var mx = Math.max; var r = mx.call(null, 1, 2);",
      runnerOptions(),
      "Math.max called through a value",
      (source) => runInNewContext(source, {}),
    );
  });
});
