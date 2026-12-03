// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

it(
  "joins through the same native identity for direct and borrowed calls",
  () =>
    agrees(`
var array = [1, , undefined, null, "z"];
var join = Array.prototype.join;
var borrowed = join.call({ 0: "x", 2: "z", length: 3 }, "-");
var out = array.join() + ":" + array.join(undefined) + ":" + borrowed;
`),
  300_000,
);

it(
  "reads length once before converting the separator and visits indices in order",
  () =>
    agrees(`
var trace = "";
var value = { toString: function () { trace += "v"; return "zero"; } };
var obj = {
  get length() { trace += "l"; return 3; },
  get 0() { trace += "a"; return value; },
  get 1() { trace += "b"; return undefined; },
  get 2() { trace += "c"; return "two"; }
};
var separator = { toString: function () { trace += "s"; return "-"; } };
var out = Array.prototype.join.call(obj, separator) + ":" + trace;
`),
  300_000,
);
