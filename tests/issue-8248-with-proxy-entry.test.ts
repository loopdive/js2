// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { afterEach, it, vi } from "vitest";

import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it(
  "preserves a Proxy during with entry and propagates an abrupt HasBinding",
  () =>
    agreesWithNode(
      `var out = "", sentinel = {};
var scope = new Proxy({}, {
  has: function (target, key) { out += key; throw sentinel; },
  get: function () { out += "unexpected"; }
});
with (scope) {}
out += "entered:";
try { with (scope) { missingName; } }
catch (e) { out += ":" + (e === sentinel); }`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180_000,
);
