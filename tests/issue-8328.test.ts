// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it(
  "String.fromCodePoint through the realm: direct, saved and applied calls",
  () =>
    agreesWithNode(
      `
var f = String.fromCodePoint;
var units = function (s) {
  var codes = [];
  for (var i = 0; i < s.length; i++) codes.push(s.charCodeAt(i));
  return codes.join(",");
};
var raised = function (value) {
  try { String.fromCodePoint(65, value); } catch (e) { return e instanceof RangeError; }
  return false;
};
var trace = "";
var arg = function (x) {
  return { valueOf: function () { trace += x; return 0x1f600 + x; } };
};
var ordered = String.fromCodePoint(arg(1), arg(2));
var ranges = [];
for (var cp = 0xfffe; cp <= 0x10001; cp++) ranges.push(cp);
var out = [
  "[" + String.fromCodePoint() + "]",
  String.fromCodePoint(65, 0x42, "67", -0, true),
  units(f(0x10000, 0x10ffff, 0xffff, 0xd800, 0x1f4a9)),
  units(String.fromCodePoint.apply(null, ranges)),
  units(ordered) + ":" + trace,
  [-1, 1.5, 0x110000, NaN, Infinity, -Infinity, undefined, "x"].map(raised).join(""),
  raised(66) + "|" + String.fromCodePoint.length + "|" + String.fromCodePoint.name,
].join("|");
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  300_000,
);
