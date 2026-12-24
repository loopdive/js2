// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8859) String.prototype.codePointAt (§22.1.3.4) on the Prepared path; each program's answer is Node's.
import { describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

describe("#8859 — String.prototype.codePointAt agrees with node", () => {
  it.each([
    [
      "every index of a string with pairs, lone and reversed surrogates",
      `var strings = ["ab", "a\\ud83d\\ude00b", "\\ud83d", "\\ude00", "\\ude00\\ud83d", "\\ud83d\\ud83d\\ude00",
  "\\ud800\\udc00", "\\udbff\\udfff", "\\ud7ff\\udc00", "\\ue000\\udc00", "\\ud800\\udbff", "\\ud800\\ue000", ""];
var out = "";
for (var k = 0; k < strings.length; k++)
  for (var i = -1; i <= strings[k].length; i++) out += strings[k].codePointAt(i) + ",";`,
    ],
    [
      "the position's conversion",
      `var s = "a\\ud83d\\ude00";
var positions = [undefined, null, NaN, true, "1", "x", 1.9, -0.9, -1, Infinity, -Infinity, 4294967296, 2147483647, { valueOf: function () { return 1; } }];
var out = String(s.codePointAt());
for (var i = 0; i < positions.length; i++) out += "," + s.codePointAt(positions[i]);`,
    ],
    [
      "the receiver converts before the position, and an abrupt or uncoercible one throws",
      `var log = "";
var r = { toString: function () { log += "r"; return "xyz"; } };
var p = { valueOf: function () { log += "p"; return 2; } };
function caught(g) { try { return g(); } catch (e) { return e instanceof TypeError ? "TE" : e; } }
var at = String.prototype.codePointAt;
var out = at.call(r, p) + log + at.call(123, 1) + at.call(true) + at.call(new String("q"), 0)
  + caught(function () { return at.call(null, p); }) + caught(function () { return at.call(undefined); })
  + caught(function () { return at.call({ toString: function () { throw "own"; } }, p); })
  + caught(function () { return "a".codePointAt(Symbol("s")); }) + log;`,
    ],
    [
      "the method's own properties, and one of the program's by the same name",
      `var at = String.prototype.codePointAt;
var own = { codePointAt: function (i) { return "own" + i; } };
function read(v) { return v.codePointAt(0); }
var out = at.name + at.length + typeof at + ("prototype" in at) + read(own) + read("z");`,
    ],
    [
      "json5's and string-width's walk by code points",
      `var out = "";
var source = "{\\ud83d\\ude00: 1}";
var pos = 0;
function peek() { if (source[pos]) return String.fromCodePoint(source.codePointAt(pos)); }
for (var c = peek(); c !== undefined; c = peek()) { out += c + "|" + c.length + ";"; pos += c.length; }
for (var ch of "a\\ud83d\\ude00\\u4e00") out += ch.codePointAt(0) + ";";`,
    ],
  ])("%s", (_label, body) => agrees(body), SLOW);
});
