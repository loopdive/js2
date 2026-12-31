// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#4492 wave-5 — Function.prototype.toString / Object.prototype.valueOf as VALUES", () => {
  itAnswersAsNode([
    [
      "`Function.prototype.toString.call(f)` returns a string instead of throwing",
      `export function test(): any { function f() {} var g = Function.prototype.toString; var s = g.call(f); return (typeof s === "string" && s.length > 0) ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "§20.2.3.5 step 4 — a NON-callable `this` still throws a TypeError",
      "export function test(): any { var threw = 0; var g = Function.prototype.toString; try { g.call({}); } catch (e) { threw = (e instanceof TypeError) ? 1 : 2; } return threw; }",
      { test: [] },
    ],
    [
      "`Object.prototype.valueOf.call(o)` is the receiver, not a refusal",
      "export function test(): any { var o = { a: 1 }; var g = Object.prototype.valueOf; return g.call(o) === o ? 1 : 0; }",
      { test: [] },
    ],
    [
      "§7.1.18 — `Object.prototype.valueOf` on a nullish `this` throws a TypeError",
      "export function test(): any { var threw = 0; var g = Object.prototype.valueOf; try { g.call(null); } catch (e) { threw = (e instanceof TypeError) ? 1 : 2; } return threw; }",
      { test: [] },
    ],
    [
      "`String(f)` honours an OWN toString on the function object",
      `export function test(): any { var want = ""; var want__c = ["O", "W", "N", "_", "F", "_", "T", "S"]; for (var want__i = 0; want__i < want__c.length; want__i++) { want = want + want__c[want__i]; } function f() {} f.toString = function () { return "OWN_F_TS"; }; return String(f) === want ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "a TEMPLATE substitution honours the same own toString",
      `export function test(): any { var want = ""; var want__c = ["O", "W", "N", "_", "F", "_", "T", "S"]; for (var want__i = 0; want__i < want__c.length; want__i++) { want = want + want__c[want__i]; } function f() {} f.toString = function () { return "OWN_F_TS"; }; return \`\${f}\` === want ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "`String(f)` honours a `Function.prototype.toString` override (test262 S15.5.2.1_A1_T8)",
      `export function test(): any { var want = ""; var want__c = ["S", "H", "I", "F", "T", "E", "D"]; for (var want__i = 0; want__i < want__c.length; want__i++) { want = want + want__c[want__i]; } Function.prototype.toString = function () { return "SHIFTED"; }; var f = function () {}; return String(f) === want ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "§7.1.1.1 — an object-returning own toString falls through to own valueOf (S15.5.2.1_A1_T11)",
      `export function test(): any { var want = ""; var want__c = ["t", "r", "u", "e"]; for (var want__i = 0; want__i < want__c.length; want__i++) { want = want + want__c[want__i]; } function obj() {} obj.valueOf = function () { return true; }; obj.toString = function () { return {}; }; return String(obj) === want ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "Array constructor uses Object.prototype.toString after Function prototype transfer",
      `export function test(): any { var want = ""; var want__c = ["[", "o", "b", "j", "e", "c", "t", " ", "F", "u", "n", "c", "t", "i", "o", "n", "]"]; for (var want__i = 0; want__i < want__c.length; want__i++) { want = want + want__c[want__i]; } Function.prototype.toString = Object.prototype.toString; var got = Array.toString(); return got === want ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "a RegExp own toString transfer observes the RegExp brand",
      `export function test(): any { var want = ""; var want__c = ["[", "o", "b", "j", "e", "c", "t", " ", "R", "e", "g", "E", "x", "p", "]"]; for (var want__i = 0; want__i < want__c.length; want__i++) { want = want + want__c[want__i]; } var re = new RegExp(); re.toString = Object.prototype.toString; var got = re.toString(); return got === want ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "`Function.prototype.toString = …` is honoured through the EXTERNREF dispatcher too",
      `export function test(): any { var want = ""; var want__c = ["S", "H", "I", "F", "T", "E", "D"]; for (var want__i = 0; want__i < want__c.length; want__i++) { want = want + want__c[want__i]; } Function.prototype.toString = function () { return "SHIFTED"; }; var f = function () {}; var s = String(f); return (s === want && s.length === 7) ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "`new String(x) == …` observes an own valueOf (test262 S15.5.5.1_A5)",
      `export function test(): any { var want = ""; var want__c = ["e", "d"]; for (var want__i = 0; want__i < want__c.length; want__i++) { want = want + want__c[want__i]; } var s = new String("ABCABC"); s.valueOf = function () { return "ed"; }; s.toString = function () { return "ed"; }; return (s == want) ? 1 : 0; }`,
      { test: [] },
    ],
    [
      '`"" + new String(x)` observes the same own valueOf',
      `export function test(): any { var want = ""; var want__c = ["e", "d"]; for (var want__i = 0; want__i < want__c.length; want__i++) { want = want + want__c[want__i]; } var s = new String("ABCABC"); s.valueOf = function () { return "ed"; }; return (("" + s) === want) ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "…but §22.1.4.1 `.length` still reads [[StringData]], NOT the override",
      `export function test(): any { var n = 0; var s = new String("ABCABC"); for (var i = 0; i < 1; i++) { s.valueOf = function () { return "ed"; }; s.toString = function () { return "ed"; }; } n = s.length; return n === 6 ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "…and the String-exotic INDEX read is likewise unmoved by the override",
      `export function test(): any { var s = new String("ABCABC"); s.toString = function () { return "ed"; }; var got = ""; for (var i = 0; i < 3; i++) { got = got + s[i]; } var want = ""; var want__c = ["A", "B", "C"]; for (var want__i = 0; want__i < want__c.length; want__i++) { want = want + want__c[want__i]; } return got === want ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "a wrapper with NO override still reduces through its internal slot",
      `export function test(): any { var s = new String("XYZ"); var n = new Number(7); var b = new Boolean(true); var want = ""; var want__c = ["X", "Y", "Z"]; for (var want__i = 0; want__i < want__c.length; want__i++) { want = want + want__c[want__i]; } return ((s == want) && (n == 7) && (b == true) && (n + 1) === 8 && s.length === 3) ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "CONTROL — a NAMED array receiver DOES honour the override",
      `export function test(): any { var want = ""; var want__c = ["_", "_", "A", "R", "R", "A", "Y", "_", "_"]; for (var want__i = 0; want__i < want__c.length; want__i++) { want = want + want__c[want__i]; } Array.prototype.toString = function () { return "__ARRAY__"; }; var a = new Array; return String(a) === want ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "CONTROL — a direct `a.toString()` on a named array honours it too",
      `export function test(): any { var want = ""; var want__c = ["_", "_", "A", "R", "R", "A", "Y", "_", "_"]; for (var want__i = 0; want__i < want__c.length; want__i++) { want = want + want__c[want__i]; } Array.prototype.toString = function () { return "__ARRAY__"; }; var a = new Array; return a.toString() === want ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "`String(new Array)` — INLINE receiver ignores it (test262 S15.5.1.1_A1_T8)",
      `export function test(): any { var want = ""; var want__c = ["_", "_", "A", "R", "R", "A", "Y", "_", "_"]; for (var want__i = 0; want__i < want__c.length; want__i++) { want = want + want__c[want__i]; } Array.prototype.toString = function () { return "__ARRAY__"; }; return String(new Array) === want ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "`String([1, 2])` — an inline LITERAL receiver ignores it as well",
      `export function test(): any { var want = ""; var want__c = ["_", "_", "A", "R", "R", "A", "Y", "_", "_"]; for (var want__i = 0; want__i < want__c.length; want__i++) { want = want + want__c[want__i]; } Array.prototype.toString = function () { return "__ARRAY__"; }; return String([1, 2]) === want ? 1 : 0; }`,
      { test: [] },
    ],
    [
      '`"" + a` honours the override with a NAMED receiver (FIXED by #4663)',
      `export function test(): any { var want = ""; var want__c = ["_", "_", "A", "R", "R", "A", "Y", "_", "_"]; for (var want__i = 0; want__i < want__c.length; want__i++) { want = want + want__c[want__i]; } Array.prototype.toString = function () { return "__ARRAY__"; }; var a = new Array; return ("" + a) === want ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "CONTROL — the PROTOTYPE object carries the override and it is callable",
      `export function test(): any { var want = ""; var want__c = ["v", "7"]; for (var want__i = 0; want__i < want__c.length; want__i++) { want = want + want__c[want__i]; } var k = ""; var kc = ["t","o","S","t","r","i","n","g"]; for (var ki = 0; ki < kc.length; ki++) { k = k + kc[ki]; } function F(v) { this.value = v; } F.prototype.toString = function () { return "v" + this.value; }; var p = F.prototype; return ((k in p) && typeof p[k] === "function" && p[k].call({ value: 7 }) === want) ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "CONTROL — the instance's prototype LINK is the right object",
      `export function test(): any {  function F(v) { this.value = v; } F.prototype.toString = function () { return "v" + this.value; }; var inst = new F(7); return Object.getPrototypeOf(inst) === F.prototype ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "CONTROL — the compile-time member dispatch `inst.toString()` is correct",
      `export function test(): any { var want = ""; var want__c = ["v", "7"]; for (var want__i = 0; want__i < want__c.length; want__i++) { want = want + want__c[want__i]; } function F(v) { this.value = v; } F.prototype.toString = function () { return "v" + this.value; }; var inst = new F(7); return inst.toString() === want ? 1 : 0; }`,
      { test: [] },
    ],
    [
      'a RUNTIME lookup from the instance misses it — `"toString" in inst`',
      `export function test(): any { var k = ""; var kc = ["t","o","S","t","r","i","n","g"]; for (var ki = 0; ki < kc.length; ki++) { k = k + kc[ki]; } function F(v) { this.value = v; } F.prototype.toString = function () { return "v" + this.value; }; var inst = new F(7); return (k in inst) ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "…so `String(new F())` cannot see it either",
      `export function test(): any { var want = ""; var want__c = ["v", "7"]; for (var want__i = 0; want__i < want__c.length; want__i++) { want = want + want__c[want__i]; } function F(v) { this.value = v; } F.prototype.toString = function () { return "v" + this.value; }; var inst = new F(7); return String(inst) === want ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "CONTROL — `Object.prototype.toString.call(Math)` IS `[object Math]`",
      `export function test(): any { var want = ""; var want__c = ["[", "o", "b", "j", "e", "c", "t", " ", "M", "a", "t", "h", "]"]; for (var want__i = 0; want__i < want__c.length; want__i++) { want = want + want__c[want__i]; } return Object.prototype.toString.call(Math) === want ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "`String(Math)` is not",
      `export function test(): any { var want = ""; var want__c = ["[", "o", "b", "j", "e", "c", "t", " ", "M", "a", "t", "h", "]"]; for (var want__i = 0; want__i < want__c.length; want__i++) { want = want + want__c[want__i]; } return String(Math) === want ? 1 : 0; }`,
      { test: [] },
    ],
    [
      '`"" + Math` is not either — the miss is the terminal, not one call site',
      `export function test(): any { var want = ""; var want__c = ["[", "o", "b", "j", "e", "c", "t", " ", "M", "a", "t", "h", "]"]; for (var want__i = 0; want__i < want__c.length; want__i++) { want = want + want__c[want__i]; } var m = Math; return ("" + m) === want ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "CONTROL — the ARGUMENTS object's compile-time tag is `[object Arguments]`",
      `export function test(): any { var want = ""; var want__c = ["[", "o", "b", "j", "e", "c", "t", " ", "A", "r", "g", "u", "m", "e", "n", "t", "s", "]"]; for (var want__i = 0; want__i < want__c.length; want__i++) { want = want + want__c[want__i]; } var argObj = function () { return arguments; }(1, 2, true); return Object.prototype.toString.call(argObj) === want ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "`String(<arguments>)` observes the Arguments tag (test262 trim/15.5.4.20-2-51)",
      `export function test(): any { var want = ""; var want__c = ["[", "o", "b", "j", "e", "c", "t", " ", "A", "r", "g", "u", "m", "e", "n", "t", "s", "]"]; for (var want__i = 0; want__i < want__c.length; want__i++) { want = want + want__c[want__i]; } var argObj = function () { return arguments; }(1, 2, true); return String(argObj) === want ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "CONTROL — `Object.prototype.toString.call(Number.prototype)` IS `[object Number]`",
      `export function test(): any { var want = ""; var want__c = ["[", "o", "b", "j", "e", "c", "t", " ", "N", "u", "m", "b", "e", "r", "]"]; for (var want__i = 0; want__i < want__c.length; want__i++) { want = want + want__c[want__i]; } return Object.prototype.toString.call(Number.prototype) === want ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "…but the SAME object obtained via `Object.getPrototypeOf` is not (test262 Number/15.7.4-1)",
      `export function test(): any { var want = ""; var want__c = ["[", "o", "b", "j", "e", "c", "t", " ", "N", "u", "m", "b", "e", "r", "]"]; for (var want__i = 0; want__i < want__c.length; want__i++) { want = want + want__c[want__i]; } var np = Object.getPrototypeOf(new Number(42)); return Object.prototype.toString.call(np) === want ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "CONTROL — `s.toString()` answers the own method",
      `export function test(): any { var want = ""; var want__c = ["e", "d"]; for (var want__i = 0; want__i < want__c.length; want__i++) { want = want + want__c[want__i]; } var s = new String("ABCABC"); s.valueOf = function () { return "ed"; }; s.toString = function () { return "ed"; }; return s.toString() === want ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "CONTROL — a template substitution answers it",
      `export function test(): any { var want = ""; var want__c = ["e", "d"]; for (var want__i = 0; want__i < want__c.length; want__i++) { want = want + want__c[want__i]; } var s = new String("ABCABC"); s.valueOf = function () { return "ed"; }; s.toString = function () { return "ed"; }; return \`\${s}\` === want ? 1 : 0; }`,
      { test: [] },
    ],
    [
      "`String(new String(x))` does not",
      `export function test(): any { var want = ""; var want__c = ["e", "d"]; for (var want__i = 0; want__i < want__c.length; want__i++) { want = want + want__c[want__i]; } var s = new String("ABCABC"); s.valueOf = function () { return "ed"; }; s.toString = function () { return "ed"; }; return String(s) === want ? 1 : 0; }`,
      { test: [] },
    ],
  ]);
});
