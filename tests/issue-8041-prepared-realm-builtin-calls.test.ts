// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8041 — on the Prepared path Object.is (SameValue), called directly and through a value, agrees with node. Each
// compile takes seconds, so the sub-checks are batched.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;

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
