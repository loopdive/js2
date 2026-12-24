// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9144) String.prototype.padStart, padEnd, at, isWellFormed and toWellFormed of values without a type, against Node.
import { describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

describe("#9144 String methods of a value without a type agree with Node", () => {
  it.each([
    [
      "lengths below, at and past the string's, a filler cut in its middle",
      `function p(s, n, f) { return [s.padStart(n, f), s.padEnd(n, f)].join("/"); }
var out = [p("abc", 2, "x"), p("abc", 3, "x"), p("abc", 4, "xyz"), p("abc", 6, "xyz"), p("abc", 11, "xyz"), p("", 5, "12")].join("|");`,
    ],
    [
      "arguments that are absent, undefined, null, NaN, negative, fractional, texts and the empty filler",
      `function p(s) { return [s.padStart(), s.padEnd(5), s.padStart(5, undefined), s.padEnd(6, null), s.padStart(NaN, "x"),
  s.padEnd(-1, "x"), s.padStart(4.9, 0), s.padEnd("7", 12), s.padStart(1e12, ""), s.padEnd(undefined, "x")]; }
var out = p("abc").join("|");`,
    ],
    [
      "the order of the conversions; a filler that is not needed is not converted",
      `var log = ""; function v(n, x) { return { toString: function () { log += n; return x; }, valueOf: function () { log += n; return x; } }; }
var a = String.prototype.padEnd.call(v("s", "ab"), v("n", 5), v("f", "-+"));
var b = String.prototype.padStart.call(v("S", "ab"), v("N", 1), v("F", "-+"));
var out = a + "|" + b + "|" + log;`,
    ],
    [
      "errors: a receiver without a text, a length past the limit, a filler that has none",
      `function name(f) { try { return f().length; } catch (e) { return e.name + (e instanceof RangeError ? ": " + e.message : ""); } }
var pad = String.prototype.padStart, s = "abc";
var out = [name(function () { return pad.call(null, 1); }), name(function () { return pad.call(undefined, 1); }),
  name(function () { return s.padEnd(Infinity, "ab"); }), name(function () { return s.padEnd(5, Symbol()); })].join("|");`,
    ],
    [
      "through a value, on a number, of code units, and its own name and length",
      `var f = "".padEnd, g = "padStart", n = 7; function two(x) { return String(x)[g](2, "0"); }
var out = [f.call(12, 5, "ab"), two(n), two(12), "\\u{1F600}".padEnd(5, "\\u{1F601}").length, f.name, f.length].join("|");`,
    ],
    [
      "at: from both ends, outside, fractions, NaN, a text, the empty string, on an array and a string alike",
      `function a(s, i) { return String(s.at(i)); }
var out = [a("abc", 0), a("abc", 2), a("abc", 3), a("abc", -1), a("abc", -3), a("abc", -4), a("abc", 1.9), a("abc", -0.5),
  a("abc", NaN), a("abc", "1"), a("abc"), a("", 0), a("", -1), a("abc", Infinity), a("abc", -Infinity), a([7, 8], -1),
  "\\uD83D\\uDE00".at(1) === "\\uDE00", "".at.name, "".at.length].join("|");`,
    ],
    [
      "isWellFormed and toWellFormed: pairs, lone halves at the start, in the middle, at the end and in a row",
      `function w(s) { var t = s.toWellFormed(); return [s.isWellFormed(), t.length, t.isWellFormed(),
  t.split("").map(function (c) { return c.charCodeAt(0); }).join(" ")].join(); }
var out = [w(""), w("abc"), w("a\\uD83D\\uDE00b"), w("\\uDE00a"), w("a\\uD83Db"), w("ab\\uD83D"), w("\\uD83D\\uD83D\\uDE00"),
  w("\\uDE00\\uD83D"), w("\\uD7FF\\uE000\\uFFFD")].join("|");`,
    ],
    [
      "at, isWellFormed and toWellFormed through a value: a null receiver, a number, the conversions",
      `function name(f) { try { return String(f()); } catch (e) { return e.name; } }
var p = String.prototype, o = { toString: function () { return "xy"; } };
var out = [name(function () { return p.at.call(null, 0); }), name(function () { return p.isWellFormed.call(undefined); }),
  name(function () { return p.toWellFormed.call(null); }), name(function () { return p.at.call(o, -1); }),
  name(function () { return p.isWellFormed.call(12); }), name(function () { return p.toWellFormed.call(o); }),
  name(function () { return "a".at(Symbol()); }), name(function () { return "a".at(1n); })].join("|");`,
    ],
  ])("%s", (_what, body) => agrees(body), 60_000);
});
