// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7693 — a string's own `length` and index keys, and String.prototype's slice, charAt, lastIndexOf, substr and
// substring on the Prepared standalone path, each on a dynamic receiver (a parameter, `this.input`) and a typed one (a
// script var, a literal). Each program computes `out` and is checked against node, with a wrong answer that must throw
// (tests/helpers/prepared-node-agreement.ts).
import { describe, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
// node runs each program in a fresh realm: some write a built-in prototype.
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);
/** `f(…)`'s answers, each followed by a bar. */
const each = (f: string, ...calls: string[]) => calls.map((args) => `${f}(${args}) + "|"`).join(" + ");

describe("#7693 — a string's own length and index keys agree with node", () => {
  it.each([
    [
      "length: ASCII, empty, a surrogate pair, a concatenation, a typed string, this.input",
      `function len(s) { return s.length; }
function P(input) { this.input = input; this.pos = 1; }
P.prototype.rest = function () { return this.input.length - this.pos; };
var typed = "abcdef";
var out = ${each("len", '"abc"', '""', '"a\\ud83d\\ude00"', '"ab" + "cde"')} + typed.length + "|" + new P("abcd").rest();`,
    ],
    [
      "index: constant and computed, in range, out of range, negative, fractional, NaN, a lone surrogate half",
      `function at(s, i) { return s[i]; }
function first(s) { return s[0] + s[1] + s[5]; }
var typed = "xyz"; var i = 1;
var out = ${each("at", '"abc", 2', '"abc", 3', '"abc", -1', '"abc", 1.5', '"abc", NaN', '"abc", -0', '"\\ud83d\\ude00", 0', '"abc", Infinity', '"abc", 4294967296')}
  + first("abc") + first("\\ud83d\\ude00") + typed[i] + typed[0] + typed[2];`,
    ],
    [
      "index: a key the string does not own reads through String.prototype",
      `String.prototype[-1] = "M"; String.prototype[1.5] = "H"; String.prototype.x = "X";
function at(s, i) { return s[i]; }
function x(s) { return s.x + s[9]; }
var out = at("abc", -1) + at("abc", 1.5) + at("abc", 7) + at("abc", 1) + x("abc");`,
    ],
    [
      "(#7350 B3c) a computed string key: length, a canonical index, else the prototype chain",
      `String.prototype["01"] = "N";
function at(s, k) { return s[k]; }
var out = at("abc", "length") + at("abc", "1") + at("abc", "01") + typeof at("abc", "3") + at("abc", "-0");`,
    ],
  ])("%s", (_label, body) => agrees(body), SLOW);
});

describe("#7693 — String.prototype methods agree with node", () => {
  it.each([
    [
      "slice: no arguments, one, two, negative bounds, end undefined, start past end, NaN, ±Infinity, typed",
      `function sl(s, a, b) { return s.slice(a, b); }
function none(s) { return s.slice() + "|" + s.slice(2) + "|"; }
var typed = "abcdef";
var out = ${each("sl", '"abcdef", 1, 3', '"abcdef", -2', '"abcdef", -4, -1', '"abcdef", 2, undefined', '"abcdef", 4, 1', '"abcdef", NaN, 2', '"abcdef", -Infinity, Infinity', '"abcdef", Infinity')}
  + none("abcdef") + typed.slice(1) + "|" + typed.slice(-3, -1) + "|" + "abcdef".slice(2, 4);`,
    ],
    [
      "charAt: in range, out of range, negative, absent, Infinity, fractional, a surrogate half, typed",
      `function ch(s, i) { return s.charAt(i); }
function none(s) { return s.charAt(); }
var typed = "xyz";
var out = ${each("ch", '"abc", 1', '"abc", 3', '"abc", -1', '"abc", Infinity', '"abc", -Infinity', '"abc", 1.7', '"a\\ud83d\\ude00", 1', '"abc", 4294967296')}
  + none("abc") + typed.charAt(2) + typed.charAt(9);`,
    ],
    [
      "lastIndexOf: found, not found, a position, position undefined and NaN, an empty needle, absent arguments",
      `function li(s, x, p) { return s.lastIndexOf(x, p); }
function none(s) { return s.lastIndexOf(); }
var typed = "abcb";
var out = ${each("li", '"abcb", "b"', '"abcb", "z"', '"abcb", "b", 2', '"abcb", "b", undefined', '"abcb", "b", NaN', '"abcb", ""', '"abcb", "", 2', '"abcb", "b", -5', '"abcb", "a", -5', '"abcb", "b", Infinity')}
  + none("an undefined") + typed.lastIndexOf("b", 2);`,
    ],
    [
      "substr and substring: negative start, absent and undefined length or end, swapped bounds, typed",
      `function sr(s, a, b) { return s.substr(a, b); }
function sg(s, a, b) { return s.substring(a, b); }
var typed = "abcdef";
var out = ${each("sr", '"abcdef", 1, 3', '"abcdef", -3', '"abcdef", -3, 2', '"abcdef", 2, -1', '"abcdef", 2, undefined', '"abcdef", 9', '"abcdef", 0, Infinity', '"abcdef", -Infinity, 2')}
  + ${each("sg", '"abcdef", 1, 3', '"abcdef", 3, 1', '"abcdef", -3', '"abcdef", 2, undefined', '"abcdef", NaN, 2', '"abcdef", 9, 2')}
  + typed.substr(2, 2) + typed.substring(4, 1);`,
    ],
    [
      "indexOf and charCodeAt still agree; arguments convert left to right after the receiver",
      `var log = "";
var a = { valueOf: function () { log += "a"; return 1; } };
var e = { valueOf: function () { log += "e"; return 3; } };
function io(s, x) { return s.indexOf(x); }
function cc(s, i) { return s.charCodeAt(i); }
function conv(s) { return s.slice(a, e) + s.substr(a, e) + s.substring(e, a) + s.charAt(a) + s.lastIndexOf("b", e); }
var out = ${each("io", '"abc", "z"', '"abc", "c"')} + ${each("cc", '"abc", 5', '"abc", 1')} + conv("abcdef") + log;`,
    ],
    [
      "a method called on undefined or null throws the TypeError",
      `function te(g) { try { g(); return "none"; } catch (e) { return e instanceof TypeError ? "TE" : "other"; } }
var sl = String.prototype.slice, ch = String.prototype.charAt, li = String.prototype.lastIndexOf;
var sr = String.prototype.substr, sg = String.prototype.substring;
var out = te(function () { sl.call(undefined, 1); }) + te(function () { ch.call(null); })
  + te(function () { li.call(undefined, "a"); }) + te(function () { sr.call(null, 1); })
  + te(function () { sg.call(undefined, 1, 2); }) + sl.call("abc", 1);`,
    ],
    [
      "positions past the i32 range saturate to the same answers",
      `function f(s) {
  return s.substr(2147483647, 2147483647) + "|" + s.slice(-2147483649, -1) + "|" + s.slice(3e9) + "|"
    + s.lastIndexOf("", 3e9) + "|" + s.charAt(-2147483649) + "|" + s.substring(-3e9, 3e9);
}
var out = f("abcdef");`,
    ],
    [
      "acorn's shapes",
      `function Parser(input) { this.input = input; this.pos = 0; this.start = 1; this.end = 4; }
Parser.prototype.read = function () {
  var word = this.input.slice(this.start, this.end), p = 6;
  return word + (this.input[this.pos] === "{") + (this.input.lastIndexOf("\\n", p - 1) + 1)
    + this.input.charAt(this.end) + word.length;
};
var out = new Parser("{abc\\nde").read();`,
    ],
  ])("%s", (_label, body) => agrees(body), SLOW);
});

describe("#7693 — a String method's name makes no String object", () => {
  // Spelling a method the realm runs holds String.prototype; an object's index keys stay the object's own.
  it.each([
    [
      "constant and computed index reads of an object and an array beside .slice() and .indexOf()",
      `function id(x) { return x; }
var o = id({ 0: "a", 1: "b", slice: function () { return "S"; } }); var a = id(["p", "q"]); var k = id(1);
var out = o[0] + o[k] + o.slice() + a[0] + a[k] + "abc".indexOf("c");`,
    ],
    [
      "constant and computed index writes of an object beside .lastIndexOf()",
      `function id(x) { return x; }
var o = id({ 0: "a", 1: "b" }); var k = id(1);
o[0] = "w"; o[k] = "v";
var out = o[0] + o[1] + "abca".lastIndexOf("a");`,
    ],
    [
      "an `in` of an index key the object lacks beside .slice()",
      `function f(o) { return (5 in o) + "|" + (0 in o) + "|" + "abc".slice(1); }
var out = f({ 0: "z" });`,
    ],
  ])("%s", (_label, body) => agrees(body), SLOW);
});

describe("#7693 — a borrowed method boxes no string beside a String method's name", () => {
  // Spelling .slice holds String.prototype but makes no String object: a borrowed method that would box the string
  // aborts, as on a program that holds neither.
  const program = (call: string) =>
    `function id(x) { return x; }
function t(s) { return s.slice(1); }
var S = id("abc"); var r = ${call} + t(S);`;
  it.each([
    ["join", "Array.prototype.join.call(S)", "Array.prototype.join receiver needs an unheld primitive wrapper"],
    [
      "join with a separator",
      'Array.prototype.join.call(S, "-")',
      "Array.prototype.join receiver needs an unheld primitive wrapper",
    ],
  ])("%s aborts", (_label, call, reason) => abortsAtRunTime(program(call), runnerOptions(), reason), SLOW);
  // A held Object.prototype.valueOf boxes a primitive (#7557), so the program may hold String objects.
  it(
    "Object.prototype.valueOf boxes it",
    () =>
      agrees(`function id(x) { return x; }
function t(s) { return s.slice(1); }
var S = id("abc"); var w = Object.prototype.valueOf.call(S);
var out = typeof w + t(S);`),
    SLOW,
  );
  it(
    "pop throws the TypeError node throws",
    () =>
      agrees(`function id(x) { return x; }
function t(s) { return s.slice(1); }
var S = id("abc"), out;
try { Array.prototype.pop.call(S); out = "no"; } catch (e) { out = String(e instanceof TypeError); }
out = out + t(S);`),
    SLOW,
  );
});

describe("#7693 — a write of a string's own key beside a String method's name", () => {
  // Spelling .slice holds String.prototype, which has a `length` of its own; the string's own read-only key shadows it.
  it.each([
    [
      "sloppy: the write is ignored",
      `function w(s) { s.length = 9; s[0] = "z"; return s.length + s[0]; }
var out = w("abc") + "|" + "abc".slice(1);`,
    ],
    [
      "strict: the write throws a TypeError",
      `function w(s) { "use strict"; try { s.length = 9; return "no"; } catch (e) { return String(e instanceof TypeError); } }
function v(s) { "use strict"; try { s[0] = "z"; return "no"; } catch (e) { return String(e instanceof TypeError); } }
var out = w("abc") + "|" + v("abc") + "|" + "abc".slice(1);`,
    ],
  ])("%s", (_label, body) => agrees(body), SLOW);
});

describe("#7693 — a string's Number key that is no index reads through the prototype chain", () => {
  it.each([
    [
      "String.prototype not held: the root",
      `Object.prototype[-1] = "R"; Object.prototype[1.5] = "H";
function at(s, i) { return s[i]; }
var out = String(at("abc", -1)) + at("abc", 1.5) + at("abc", 1) + at("abc", 7);`,
    ],
    [
      "String.prototype held: through it to the root",
      `Object.prototype[-1] = "R"; String.prototype[1.5] = "H";
function at(s, i) { return s[i]; }
var out = String(at("abc", -1)) + at("abc", 1.5) + at("abc", 1) + at("abc", 7) + "abc".slice(1);`,
    ],
  ])("%s", (_label, body) => agrees(body), SLOW);
});

describe("#7693 — out of scope stays the run-time abort", () => {
  it(
    "an index write past a string's length, with a setter on String.prototype",
    () =>
      abortsAtRunTime(
        `Object.defineProperty(String.prototype, "5", { set: function (v) {} });
function w(s) { s[5] = 1; return s.slice(1); }
var r = w("abc");`,
        runnerOptions(),
        "member write '5' of a string whose prototype chain holds the key",
      ),
    SLOW,
  );
});
