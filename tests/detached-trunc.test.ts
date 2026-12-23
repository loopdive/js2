// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("calls a detached Math.trunc with numeric coercion and signed zero", async () => {
  await agreesWithNode(
    `var trunc = Math.trunc;
var out = "" + trunc(-3.9) + ":" + (1 / trunc(-0.2)) + ":" + trunc() + ":" + trunc(Infinity);
var x = { valueOf: function () { out += "v"; return "2.7"; } };
function extra() { out += "e"; }
var n = trunc(x, extra());
out += ":" + n;
try { trunc(Symbol()); } catch (e) { out += ":" + e.name; }`,
    true,
    runnerOptions(),
  );
}, 120000);

it("uses the current Math.trunc property and preserves a previously saved function", async () => {
  await agreesWithNode(
    `var m = Math, saved = m.trunc;
m.trunc = function () { return 42; };
var out = "" + m.trunc(1.7) + ":" + saved(1.7);`,
    true,
    runnerOptions(),
  );
}, 120000);
