// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it(
  "shares variadic UTF-16 construction across direct and saved calls",
  () =>
    agreesWithNode(
      `
var f = String.fromCharCode;
var empty = String.fromCharCode();
var direct = String.fromCharCode(65, 66, 67, 68, 69, 70);
var wrapped = f(-1, 65.9, NaN, Infinity, 4294967361, 0xd800);
var trace = "";
function arg(x) {
  trace += x;
  return { valueOf: function () {
    trace += x + 2;
    if (String.fromCharCode(64 + x) !== (x === 1 ? "A" : "B")) throw 1;
    return 64 + x;
  } };
}
var ordered = String.fromCharCode(arg(1), arg(2));
String.fromCharCode = function () { return "override"; };
var out = empty + "|" + direct + "|" + (wrapped === "\\uffffA\\0\\0A\\ud800") + "|" +
  ordered + ":" + trace + "|" + String.fromCharCode(65) + ":" + f(65);
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  300_000,
);
