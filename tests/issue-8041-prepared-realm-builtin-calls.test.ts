// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8041 — on the Prepared path Array.prototype.concat in a program that holds Symbols (IsConcatSpreadable of `this`
// and of each argument, the length of a spreadable array-like) and Object.is (SameValue), each called directly and
// through a value, agree with node. Each compile takes seconds, so the sub-checks are batched.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;

it(
  "Array.prototype.concat honours @@isConcatSpreadable on this and on each argument",
  async () =>
    agreesWithNode(
      `var spreadable = { length: "2", 0: "a", 1: "b", 2: "unread" };
spreadable[Symbol.isConcatSpreadable] = true;
var flat = [7, 8];
flat[Symbol.isConcatSpreadable] = false;
var falsy = [1];
falsy[Symbol.isConcatSpreadable] = 0;
var reads = 0;
var counted = { length: 1, 0: "c" };
Object.defineProperty(counted, Symbol.isConcatSpreadable, { get: function () { reads++; return "yes"; } });
var r1 = [0].concat(spreadable, flat, falsy, counted, "s", 9);
var r2 = Array.prototype.concat.call(spreadable, 1);
var concat = Array.prototype.concat;
var r3 = concat.call(flat, [2, 3]);
var negative = { length: -3 };
negative[Symbol.isConcatSpreadable] = true;
var r4 = [].concat(negative);
var parts = [r1.length, r1[1], r1[2], r1[3] === flat, r1[4] === falsy, r1[5], r1[6], r1[7], reads,
  r2.length, r2[0], r2[1], r2[2], r3.length, r3[0] === flat, r3[1], r4.length];
var thrower = {};
Object.defineProperty(thrower, Symbol.isConcatSpreadable, { get: function () { throw new RangeError("spread"); } });
try { [].concat(thrower); } catch (e) { parts.push(e.constructor === RangeError); }
var out = parts.join("|");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "Object.is is SameValue, called directly and through a value",
  async () =>
    agreesWithNode(
      `var o = {};
var is = Object.is;
var parts = [Object.is(NaN, NaN), Object.is(0, -0), Object.is(-0, -0), Object.is("a", "a"), Object.is(o, o),
  Object.is(o, {}), Object.is(), Object.is(undefined), Object.is(null, undefined), Object.is(true, 1),
  is(1, 1), is.call(null, "x", "y"), is.length];
var out = parts.join("|");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);
