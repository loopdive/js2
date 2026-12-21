// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it(
  "calls the realm Function.prototype after evaluating arguments in order",
  () =>
    agreesWithNode(
      `
var out = "";
function arg(n) { out += n; return n; }
function throwFourth() { throw 4; }
var result = Function.prototype(arg(1), arg(2));
out += result === undefined;
try { Function.prototype(arg(3), throwFourth(), arg(5)); } catch (e) { out += e; }
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "uses a shadowing parameter for a local prototype method",
  () =>
    agreesWithNode(
      `
var out = "";
function local(Function) { return Function.prototype(6); }
out += local({prototype: function (n) { return n + 1; }});
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);
