// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#8347) On the Prepared path, `String.prototype.replace(<RegExp>, <function>)` is RegExp.prototype[@@replace] with
// the realm's exec: the results are collected before the first call, each call takes (matched, captures…, position,
// string, groups where named) with `this` undefined, and its answer is converted with ToString.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);
// Each case compiles and runs whole programs twice; a loaded box needs more than the default.
const SLOW = 180_000;

it(
  "a global search calls the function for every match with its captures, position and the string",
  () =>
    agrees(`
    var seen = [];
    var out = "a1b22c333".replace(/([a-z])([0-9]+)/g, function (m, letter, digits, at, s) {
      seen.push(arguments.length, m, letter, digits, at, s === "a1b22c333");
      return digits + letter;
    });
    out += "|" + "aXa".replace(/a/gi, function (m, at) { return at; }) + "|" + seen.join(",");
  `),
  SLOW,
);

it(
  "a non-global search replaces its first match from lastIndex, an absent capture is undefined",
  () =>
    agrees(`
    var re = /(x)?(a)/;
    var seen = [];
    var out = "baab".replace(re, function (m, x, a, at) {
      seen.push(m, x === undefined, a, at, arguments.length);
      return "[" + m + "]";
    });
    var sticky = /a/y;
    sticky.lastIndex = 1;
    out += "|" + "aaa".replace(/a/, function () { return "b"; }) + "|" + "ba".replace(sticky, function () { return "c"; });
    out += "|" + seen.join(",") + "|" + re.lastIndex + sticky.lastIndex;
  `),
  SLOW,
);

it(
  "the results are collected before the first call, so the function's writes to lastIndex change nothing",
  () =>
    agrees(`
    var re = /a/g;
    var calls = 0;
    var out = "aXaa".replace(re, function (m, at) { calls++; re.lastIndex = 0; return at; });
    out += "|" + calls + "|" + re.lastIndex;
  `),
  SLOW,
);

it(
  "an empty match advances, the answer is converted with ToString, and named groups are the last argument",
  () =>
    agrees(`
    var count = 0;
    var o = { toString: function () { return "T"; } };
    var out = "abc".replace(/x*/g, function () { count++; return count === 2 ? o : count; });
    out += "|" + "2024-05".replace(/(?<y>\\d+)-(?<m>\\d+)/, function () {
      var g = arguments[arguments.length - 1];
      return g.m + "/" + g.y + ":" + arguments.length;
    });
    out += "|" + "ab".replace(/b/g, function () { return null; }) + "|" + "ab".replace(/a/, function () {});
  `),
  SLOW,
);

it(
  "the function's this is the global object in sloppy code and undefined in strict code",
  () =>
    agrees(`
    var sloppy = "a".replace(/a/, function () { return typeof this; });
    var strict = "a".replace(/a/, function () { "use strict"; return String(this); });
    var out = sloppy + "," + strict + "," + String.prototype.replace.call(12321, /2/g, function (m, at) { return at; });
  `),
  SLOW,
);

it(
  "a built-in function is a replacement too, and a throwing one leaves lastIndex as the collection set it",
  () =>
    agrees(`
    var out = "a-b".replace(/-/, Number) + "|" + "abc".replace(/b/g, String) + "|" + "a1b2".replace(/\\d/g, Number);
    var re = /a/g;
    var caught = "";
    try { "aa".replace(re, function (m, at) { if (at > 0) throw "boom"; return m; }); } catch (e) { caught = e; }
    out += "|" + caught + "|" + re.lastIndex;
  `),
  SLOW,
);
