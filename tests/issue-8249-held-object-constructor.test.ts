// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { afterEach, it, vi } from "vitest";

import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it(
  "calls and constructs the live Object value",
  () =>
    agreesWithNode(
      `var C = Object, o = {}, k = 0;
var a = C(), b = new C(null), c = new C(o), d = C(o, ++k);
var out = [a !== b, a.constructor === C, c === o, d === o, k,
  C(42).valueOf(), new C(false).valueOf(), C("abc").valueOf()].join("|");`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);
it(
  "uses the current value of constructor",
  () =>
    agreesWithNode(
      `var C = Object.prototype.constructor;
var a = new C();
var holder = {constructor: function F() { this.value = 42; }};
var out = "" + (a.constructor === Object) + ":" + new holder.constructor().value;`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);
