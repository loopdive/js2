// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7676 — `Math` on the Prepared path where the fold's by-key proof fails. Proven: a program that never obtains the
// `Math` object (every reference reads an own member) cannot change it, whatever it writes elsewhere, so its calls
// fold. Dynamic: where the object escapes, is written, or is the `this` of code the program put on its chain, `Math`
// is the realm's object and a call reads the member at run time: the built-in while the member is it, the
// replacement after a write, a TypeError for a value that is not callable.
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
    "never obtained: a held defineProperty with a run-time key and a user's pow leave Math's members the built-ins",
    `var __defineProperty = Object.defineProperty;
var nonIndexNumericPropertyName = Math.pow(2, 32) - 1;
${ADD}
var k = "po" + "w", o = { max: function () { return "user"; } };
__defineProperty(o, k, { value: function () { return 7; } });
add(nonIndexNumericPropertyName); add(o.pow()); add(Math.pow(-0, 3)); add(Math.floor(-0.5)); add(Math.max(-0, 0));
add(Math.exp(1)); add(Math.round(-2.5)); add(Math.PI); out += o.max() + typeof Math;`,
  ],
  [
    "obtained: Math is an ordinary object whose members are function values; arguments convert in order",
    `${ADD}
var M = Math, p = M.pow, log = "";
var a = { valueOf: function () { log += "a"; return 2; } }, b2 = { valueOf: function () { log += "b"; return 3; } };
add(Math.pow(a, b2)); add(Math.pow(2)); add(Math.abs(null)); add(Math.max()); add(Math.max(1, "5", 3)); add(Math.min(0, -0, 0));
try { Math.max(a, { valueOf: function () { throw 8; } }, b2); } catch (e) { out += "c" + e; }
out += log + p(2, 3) + "," + Math.pow.length + Math.pow.name + "," + p.call(null, 2, 5) + (p === Math.pow) + typeof p + typeof M;
var d = Object.getOwnPropertyDescriptor(Math, "pow"), c = Object.getOwnPropertyDescriptor(Math, "PI");
out += "," + (d.value === p) + d.writable + d.enumerable + d.configurable + c.value + c.writable + c.configurable;
out += "," + Math.hasOwnProperty("pow") + Math.hasOwnProperty("nope") + Object.prototype.toString.call(Math) + typeof Math.nope;
Math.PI = 3; out += "," + Math.PI + (delete Math.PI);
try { Math(); out += "no"; } catch (e) { out += (e instanceof TypeError); }
try { new M(); out += "no"; } catch (e) { out += (e instanceof TypeError); }`,
  ],
  [
    "written: a replacement is called, by every route; a value that is not callable throws; the built-in restored answers",
    `var out = "", orig = Math.pow;
function f(x) { return Math.floor(x); }
function later() { Math.floor = function (x) { return "L" + x; }; }
out += f(1.5); later(); out += f(1.5);
var M = Math; M.ceil = function () { return "A"; }; out += Math.ceil(0.5) + Math.pow(2, 3);
Object.defineProperty(Math, "pow", { value: function (a, b) { return "D" + a + b; }, writable: true });
out += Math.pow(2, 3);
Object.defineProperty(Math, "exp", { get: function () { return function () { return "g"; }; } });
out += Math.exp(1);
Object.prototype.m = function () { this.sqrt = function () { return "T"; }; };
Math.m(); out += Math.sqrt(4);
Math.abs = 5;
try { Math.abs(1); out += "no"; } catch (e) { out += (e instanceof TypeError); }
delete Math.round;
try { Math.round(1); out += "no"; } catch (e) { out += (e instanceof TypeError); }
Math.pow = orig; out += Math.pow(2, 3) + typeof Math.round;
Math.max = function (a, b, c) { return (this === Math) + ":" + a + b + c; };
out += Math.max(1, 2, 3);`,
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
out += Math.PI;`,
  ],
];

describe("#7676 — Math where the by-key proof fails agrees with node", () => {
  for (const [title, source] of PROGRAMS)
    it(title, { timeout: SLOW }, async () => agreesWithNode(source, true, runnerOptions(), freshRealmOut));
});

describe("#7676 — what the realm's Math does not answer is refused or aborts", () => {
  it.each([
    ["a member on a legacy formula, off Math as a value", "var M = Math; var r = M.sin(1);"],
    ["a member read under a computed key", 'var k = "pow"; var M = Math; var r = M[k](2, 3);'],
    [
      "a member replaced under a computed key",
      'var k = "exp"; Math[k] = function () { return 7; }; var r = Math.exp(1);',
    ],
    ["a script var named Math", "var Math; var r = Math.abs(1);"],
    ["a call of Math in a program that creates no function value", "try { Math(); } catch (e) {}"],
    ["Math off globalThis", "globalThis.Math.pow = function () { return 7; }; var r = Math.pow(2, 3);"],
  ])("refuses %s", { timeout: SLOW }, async (_name, source) => {
    await refusal(source, runnerOptions());
  });

  it.each([
    ["Math.max called off an argument vector", "var mx = Math.max; var r = mx.call(null, 1, 2);"],
    [
      "Math read off the global object",
      "var M = this.Math; M.pow = function () { return 7; }; var r = Math.pow(2, 3);",
    ],
  ])("aborts %s", { timeout: SLOW }, async (_name, source) => {
    await abortsAtRunTime(source, runnerOptions(), undefined, (body) => runInNewContext(body, {}));
  });
});
