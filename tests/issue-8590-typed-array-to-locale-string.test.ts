// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8590 — on the Prepared path %TypedArray%.prototype.toLocaleString is Array.prototype.toLocaleString's join over the
// TypedArray's [[ArrayLength]] after ValidateTypedArray: Invoke(element, "toLocaleString") per element (a replaced
// Number.prototype.toLocaleString is observed, its abrupt completion propagates), separated by ",". A Number's
// Number.prototype.toLocaleString called through a value runs too. Each compile takes seconds, so checks are batched.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions());

it(
  "joins each element's toLocaleString, observing a replaced Number.prototype.toLocaleString",
  async () =>
    agrees(`var a = new Int16Array([42, 0, -3]); var f = new Float64Array([1.5, NaN]);
function locale(v) { return v.toLocaleString(); }
var out = a.toLocaleString() + "|" + f.toLocaleString() + "|" + new Uint8Array(0).toLocaleString() + "|" +
  locale(a[0]) + locale(-0.5) + "|";
var original = Number.prototype.toLocaleString; var calls = "";
Number.prototype.toLocaleString = function () { calls += typeof this + this + ";"; return "<" + this + ">"; };
out += a.toLocaleString() + "|" + calls + "|";
Number.prototype.toLocaleString = function () { return { toString: function () { return "s"; } }; };
out += a.toLocaleString() + "|";
Number.prototype.toLocaleString = original;
Object.defineProperty(a, "length", { value: 1 });
out += a.toLocaleString();`),
  SLOW,
);

it(
  "validates the receiver and propagates abrupt completions",
  async () =>
    agrees(`var m = Int8Array.prototype.toLocaleString;
function t(f) { try { return "ok" + f(); } catch (e) { return e === 1 ? "one" : e.constructor === TypeError ? "T" : "?"; } }
var calls = 0;
var out = t(function () { return m.call({}); }) + t(function () { return m.call([1]); }) + t(function () { return m.call(1); }) +
  t(function () { return m.call(new DataView(new ArrayBuffer(1))); }) + "|";
Number.prototype.toLocaleString = function () { calls++; if (calls === 2) throw 1; return "x"; };
out += t(function () { return new Uint32Array(3).toLocaleString(); }) + calls + "|";
Number.prototype.toLocaleString = function () { return { toString: function () { throw 1; } }; };
out += t(function () { return new Float32Array(1).toLocaleString(); }) + "|";
Number.prototype.toLocaleString = 1;
out += t(function () { return new Int8Array(1).toLocaleString(); }) + t(function () { return new Int8Array(0).toLocaleString(); });`),
  SLOW,
);

// Standalone has no ECMA-402: Number.prototype.toLocaleString is ToString (§21.1.3.4, as #2160), so the answer is
// asserted directly, not against Node's Intl grouping ("1,234.5").
it(
  "answers ToString for each Number element, without locale grouping",
  async () =>
    agreesWithNode(
      `var f = new Float64Array([1234.5, -1000, -0, Infinity]);
function locale(v) { return v.toLocaleString(); }
var out = f.toLocaleString() + "|" + locale(f[0]);`,
      true,
      runnerOptions(),
      () => "1234.5,-1000,0,Infinity|1234.5",
    ),
  SLOW,
);
