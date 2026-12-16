// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8041 — on the Prepared path Object.is (SameValue), called directly, through a value and through call/apply/bind,
// agrees with node. Each compile takes seconds, so the sub-checks are batched.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;

it(
  "Object.is is SameValue: symbols, a run-time -0, called directly, through a value, .call, .apply and .bind",
  async () =>
    agreesWithNode(
      `var o = {};
var is = Object.is;
var parts = [Object.is(NaN, NaN), Object.is(0, -0), Object.is(-0, -0), Object.is("a", "a"), Object.is(o, o),
  Object.is(o, {}), Object.is(), Object.is(undefined), Object.is(null, undefined), Object.is(true, 1),
  is(1, 1), is.call(null, "x", "y"), is.length];
var s = Symbol("s");
var negate = function (x) { return -x; };
var zero = negate(0);
var bound = Object.is.bind(null, NaN);
parts.push(Object.is(s, s), Object.is(s, Symbol("s")), Object.is(Symbol.iterator, Symbol.iterator),
  Object.is.apply(null, [o, o]), Object.is.apply(null, [0, zero]), Object.is(zero, -0), Object.is(zero, 0),
  Object.is(zero * 1, negate(0)), bound(NaN), bound(0), bound.length);
var out = parts.join("|");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);
