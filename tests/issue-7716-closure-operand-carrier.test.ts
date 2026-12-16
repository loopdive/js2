// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7716) A closure operand of `||` or `&&` (either side), or of a proven dynamic `var` initializer, goes onto the
// dynamic carrier as its function value, at module level and inside a function body. Inside a function,
// `null || function` folds to a plain closure local, whose `typeof` is a separate gap, so only the module-level program
// reads it.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

const shapes = `var holder = { hasOwn: function (obj, p) { return "held:" + p; } };
var missing = holder.absent;
var taken = missing || function (obj, p) { return "fallback:" + p; };
var kept = holder.hasOwn || (function (obj, p) { return Object.prototype.hasOwnProperty.call(obj, p); });
var both = holder.hasOwn && function (o, k) { return "and:" + k; };
var skipped = missing && function (o, k) { return "never"; };
var folded = null || function () { return "folded"; };
var named = function () { return "named"; };
var left = named || 0;`;

const results = `[
  taken({ a: 1 }, "a"), kept({ a: 1 }, "a"), both({}, "b"), String(skipped),
  folded(), left(), String(left === named), typeof taken, typeof kept, typeof both, typeof skipped,
].join(",")`;

it("puts a closure operand on the carrier at module level", async () => {
  await agrees(`${shapes}
if (!kept({ a: 1 }, "a")) throw new Error("bad");
var out = ${results} + "," + typeof folded;`);
}, 180_000);

it("puts a closure operand on the carrier inside a function body", async () => {
  await agrees(`function read() {
${shapes}
  return ${results};
}
var out = read();`);
}, 180_000);
