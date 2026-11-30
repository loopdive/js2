// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it(
  "reads UTF-16 offsets through the mutable String.prototype method",
  () =>
    agreesWithNode(
      `
var f = String.prototype.charCodeAt;
var trace = "";
var recv = { toString: function () { trace += "r"; return "a😀"; } };
var pos = { valueOf: function () { trace += "p"; return 2.9; } };
var narrowed = f.call(recv, pos);
var first = "😀".charCodeAt();
var negative = "a".charCodeAt(-1);
var big = "a".charCodeAt(Infinity);
var nullish = false;
try { f.call(null, pos); } catch (error) { nullish = error instanceof TypeError; }
String.prototype.charCodeAt = function () { return 7; };
var out = narrowed + "|" + first + "|" + (negative !== negative) + "|" + (big !== big) + "|" +
  trace + "|" + nullish + "|" + "ab".charCodeAt(1) + "|" + f.call("ab", 1);
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  300_000,
);
