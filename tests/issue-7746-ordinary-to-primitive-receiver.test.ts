// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7746) OrdinaryToPrimitive's built-in method tests read their receiver as the object the arm converts. Each program
// holds the Object family (it reads `Object.prototype`), so the root's `toString` / `valueOf` rungs are tested, and
// every operand is a dynamic parameter, so every conversion runs its object and function arms.
import { afterEach, describe, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const HELPERS = `var root = Object.prototype;
function str(v) { return String(v); }
function num(v) { return +v; }
function add(a, b) { return a + b; }
function cat(v) { return "<" + v + ">"; }`;

describe("#7746 OrdinaryToPrimitive's receiver is its own kind", () => {
  it("converts objects whose own methods answer a primitive or an object", async () => {
    await agreesWithNode(`${HELPERS}
var a = { valueOf: function () { return 7; } };
var b = { toString: function () { return "t"; } };
var c = { valueOf: function () { return {}; }, toString: function () { return "s"; } };
var d = { toString: function () { return {}; }, valueOf: function () { return 3; } };
var e = {};
var out = [str(a), num(a), add(a, 1), cat(a), str(b), num(b), add(b, 1), cat(b), str(c), num(c), add(c, 1),
  str(d), num(d), add(d, 1), str(e), num(e), add(e, "x"), cat(e)].join(",");`);
  }, 120_000);

  it("converts function values and wrappers, and tags a date", async () => {
    await agreesWithNode(`${HELPERS}
function f() {}
f.valueOf = function () { return 4; };
var g = function () {};
g.toString = function () { return "g"; };
var n = new Number(5), s = new String("w"), t = new Boolean(true);
var day = new Date(86400000);
var out = [num(f), add(f, 1), str(g), cat(g), str(n), num(n), add(n, 1), str(s), add(s, 1), num(t), add(t, 1),
  str(root.toString.call(day))].join(",");`);
  }, 120_000);

  // The fixture row prepared-proving-programs.json[804] is this program: one operand of every kind, so each
  // conversion's object and function arms read a receiver whose value may hold primitives too.
  it("converts one operand that holds objects, functions and primitives", async () => {
    await agreesWithNode(`${HELPERS}
var o = { valueOf: function () { return 2; } };
function f() {}
f.toString = function () { return "F"; };
var out = [str(o), num(o), add(o, 1), cat(o), str(f), num(f), add(f, 1), cat(f), str(1), num("s"), add(true, 1),
  cat(undefined), str(null), num(null)].join(",");`);
  }, 120_000);

  // (#8142) An array's ToPrimitive calls Array.prototype.toString, whose join the realm answers in place.
  it("converts an array through Array.prototype.toString", async () => {
    await agreesWithNode(`${HELPERS}
var arr = [1, [2, 3]];
var out = [cat(arr), str(arr), num([5]), add(arr, 1), add([], [])].join(";");`);
  }, 120_000);

  // A date's ToPrimitive still aborts at its named site: Date.prototype's conversions are not held.
  it("still aborts on a date's ToPrimitive at its named site", async () => {
    await abortsAtRunTime(
      `${HELPERS}
var out = cat(new Date(0));`,
      runnerOptions(),
      "ToPrimitive of a Date: Date.prototype's conversions, which the realm lacks",
    );
  }, 120_000);

  it("reads the root's conversion methods for a plain object, and an object without them", async () => {
    await agreesWithNode(`${HELPERS}
var plain = { k: 1 };
var bare = Object.create(null);
function attempt(f) { try { return f(); } catch (e) { return e.name; } }
var out = [str(plain), num(plain), add(plain, 2), cat(plain), attempt(function () { return str(bare); }),
  attempt(function () { return num(bare); })].join(",");`);
  }, 120_000);
});
