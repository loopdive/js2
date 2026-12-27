// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itCompletesAsNode } from "./helpers/answers-as-node.js";

/** Each script throws when something is wrong. */
const SCRIPTS = {
  typeof: `var s = String(1); if (typeof s !== "string") { throw "t"; }`,
  "strict compare": `var s = String(1); if (s !== "1") { throw "n"; }`,
  ".length": `var s = String(1); if (s.length !== 1) { throw "l"; }`,
  concatenation: `var s = String(1); var t = " " + s + " "; if (t !== " 1 ") { throw "c"; }`,
  charAt: `var s = "ab"; if (s.charAt(1) !== "b") { throw "c"; }`,
  relational: `var s = "ab"; var u = "b"; if (!(s < u)) { throw "r"; }`,
  switch: `var s = "b"; var r = 0; switch (s) { case "a": r = 1; break; case "b": r = 2; break; } if (r !== 2) { throw "s"; }`,
  "a literal index below the literal's length": `var s = "ab"; if (s[1] !== "b") { throw "e"; }`,
  "rewritten with strings, in a function too": `var s = "ab"; function w() { s = "zz"; } s = "cd"; w(); if (s !== "zz") { throw "w"; }`,
  "a typeof in the branch typeof excludes": `var s = "ab"; if (typeof s !== "string") { throw "x" + typeof s; }`,
  "a key of an open object": `var o = {}; Object.defineProperty(o, "p", { value: 1 }); var k = "p"; if (o[k] !== 1) { throw "k"; }`,
  "a loose compare with a string": `var s = "1"; if (s == "1") {} else { throw "x"; }`,
  "a local string set to null, === null": `function f() { var s = "ab"; s = null; return s === null; } if (!f()) { throw "x"; }`,
  "a local string set to null, !== null": `function f() { var s = "ab"; s = null; return s !== null; } if (f()) { throw "x"; }`,
  "a strict compare with undefined": `var s = "1"; if (s === undefined) { throw "x"; }`,
  "a relational compare with a number": `var s = "1"; if (s < 0) { throw "x"; }`,
  "a read inside a function": `var s = "ab"; function f() { return s.length; } if (f() !== 2) { throw "f"; }`,
  "no initializer": `var s; s = "ab"; var t = s + "c"; if (t.length !== 3) { throw "t"; }`,
  "a write that reads a dynamic var": `var d; d = "ab"; var r = " " + d + " "; if (r !== " ab ") { throw "r"; }`,
  "a read narrowed away by typeof": `var s = "ab"; if (typeof s !== "string") { throw "x" + s; }`,
  ".constructor": `var s = "ab"; if (s.constructor !== String) { throw "c"; }`,
  "=== null": `var s = "ab"; if (s === null) { throw "n"; }`,
  "an index the literal length does not prove": `var s = ""; if (s[0] !== undefined) { throw "e"; }`,
  "a member read other than length": `var a = "".toLowerCase(); var b = ""; if (a.index !== b.index) { throw "g"; }`,
  "a compound write": `var s = "ab"; s += 1; if (s.length !== 3) { throw "x"; }`,
  "a compound write of null": `var s = "ab"; s += null; if (s !== "abnull") { throw "x"; }`,
  "a loose compare with a number": `var s = "1"; if (s == 1) {} else { throw "x"; }`,
  "a loose compare with a boolean": `var s = "1"; if (s == true) {} else { throw "x"; }`,
  "a strict compare with a number": `var s = "1"; if (s === 1) { throw "x"; }`,
  "a strict compare with a boolean": `var s = "1"; if (s !== true) {} else { throw "x"; }`,
  "a strict compare with an object": `var s = "1"; var o = { a: 1 }; if (s === o) { throw "x"; }`,
  "a loose compare with null": `var s = "ab"; if (s == null) { throw "n"; }`,
  "an instanceof operand": `var s = "ab"; if (s instanceof Object) { throw "x"; }`,
  "a catch parameter of the same name": `var s = "ab"; try { throw 1; } catch (s) { s = 5; } if (s !== "ab") { throw "x"; }`,
  "a shadowed String, typeof": `function String(v) { return 7; } var s = String(1); if (typeof s !== "number") { throw "x"; }`,
  "a shadowed String, .length": `function String(v) { return 7; } var s = String(1); if (s.length !== undefined) { throw "x"; }`,
  "a shadowed String, concatenation": `function String(v) { return 7; } var s = String(1); if (s + "" !== "7") { throw "x"; }`,
  "a shadowed String, plus one": `function String(v) { return 7; } var s = String(1); var t = s + 1; if (t !== 8) { throw "x"; }`,
};

describe("#7346 a string module binding is an ordinary string value at its uses", () => {
  itCompletesAsNode(SCRIPTS);
});
