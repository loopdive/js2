// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10827: what JSON.stringify keeps of an object literal never shows in the text of another object. */
import { describe, it } from "vitest";
import { JSON_PUT, writesAsNode } from "./helpers/json-writer-agreement.js";

const many = (count: number) => Array.from({ length: count }, (_, i) => `n${i}: ${i}`).join(", ");
// An object is written from a kept table from the second time on.
const LITERALS = `${JSON_PUT}
  var forms = [
    function () { return { x: 1, y: "a", z: null }; },
    function () { return { z: null, y: "a", x: 1 }; },
    function () { var o = { x: 1, y: 2, z: 3 }; delete o.y; return o; },
    function () { var o = { x: 1, y: 2, z: 3 }; delete o.x; o.x = 4; return o; },
    function () { return Object.defineProperty({ x: 1, y: 2, z: 3 }, "y", { enumerable: false }); },
    function () { return Object.defineProperty({ x: 1, y: 2, z: 3 }, "y", { get() { return 7; } }); },
    function () { return { x: undefined, y: function () {}, z: Symbol() }; },
    function () { return { x: -0, y: NaN, z: 1e21 }; },
    function () { return { toJSON: 1, y: 2 }; },
    function () { return { y: 2, toJSON() { return "own"; } }; },
    function () { return { b: 1, 2: 2, 1: 1 }; },
    function () { return { [Symbol("s")]: 1, x: 2 }; },
    function () { return { 'a"b': 1, "\\n": 2, "漢": 3, "\\ud800": 4, "": 5 }; },
    function () { return { ${"k".repeat(64)}: 1, x: 2 }; },
    function () { return { ${"k".repeat(65)}: 1, x: 2 }; },
    function () { return { a: { a: { a: 1 } }, b: [{ a: 1 }, { a: { b: 2 } }] }; },
    function () { return {}; },
    function () { return { ${many(32)} }; },
    function () { return { ${many(33)} }; },
    function () { var o = {}; for (var i = 0; i < 12; i++) o["n" + i] = i; return o; },
    function () { return Object.freeze({ x: 1, y: 2, z: 3 }); },
    function () { return Object.setPrototypeOf({ x: 1, y: 2, z: 3 }, null); },
    function () { return Object.assign(Object(5), { x: 1, y: 2, z: 3 }); },
    function () { return Object.assign(new Date(0), { x: 1, y: 2, z: 3 }); },
    function () { var o = { x: 1, y: 2, z: 3 }; o.y = o; return o; },
    function () { return { x: { toJSON() { return JSON.stringify({ x: 1, y: [2] }); } }, y: 2, z: 3 }; },
  ];
  for (var round = 0; round < 4; round++) for (var form of forms) { put(form); put(form); }
  for (var form of forms) put(function () { return [form(), form(), form(), 5]; });
  Object.prototype.toJSON = function () { return "all"; };
  put(forms[0]);
  delete Object.prototype.toJSON;
  // Many forms share the kept places.
  var seed = 7, kept = [], expected = [];
  function next(limit) { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % limit; }
  for (var i = 0; i < 1500; i++) {
    var o = {}, count = next(6);
    for (var j = 0; j < count; j++) o["abcdefgh"[next(8)]] = next(3) ? next(100000) - 500 : { a: j, b: "t" };
    if (!next(4)) delete o.a;
    var text = JSON.stringify(o);
    if (i % 10 === 0) { kept.push(text); expected.push(text + "!"); }
    out += text + ";";
  }
  // Two forms that share a place, until the other one takes it.
  for (var i = 0; i < 1200; i++) {
    var o = { id: i };
    if (i % 3) o.left = 1; else o.right = 2;
    out += JSON.stringify(o) + ";";
  }
  // More forms with one place than are kept there, then texts larger than the kept buffer.
  for (var i = 0; i < 600; i++) { var o = { type: i }; o["abcdef"[i % 6]] = i; out += JSON.stringify(o) + ";"; }
  for (var i = 0; i < 3; i++) {
    var long = [];
    for (var j = 0; j < 4000 + i; j++) long.push({ id: j, name: "name " + j });
    out += JSON.stringify(long).slice(-90) + JSON.stringify({ after: i }) + ";";
  }
  // Many forms that are not known, so that few are looked up, then known ones again, and both in turn.
  for (var i = 0; i < 300; i++) { var o = {}; o["n" + i] = i; o.last = 1; out += JSON.stringify(o) + ";"; }
  for (var i = 0; i < 300; i++) out += JSON.stringify(i % 5 ? { again: i, name: "x" } : { ["r" + i]: i }) + ";";
  // Only names like toJSON need a look at it, which an enumerable or a hidden property can hold.
  for (var i = 0; i < 70; i++) {
    var o = { ["w" + i]: i, title1: 1, tables: 2, t: 3 };
    if (i % 4 === 1) o.toJSON = function () { return "own " + this.t; };
    if (i % 4 === 2) Object.defineProperty(o, "toJSON", { value: function () { return "hidden"; } });
    if (i % 4 === 3) o.toJSON = i;
    out += JSON.stringify(o) + ";" + JSON.stringify([o, { a: o }]) + ";";
  }
  // More names than the places that every text uses for their order, also in an object within one.
  for (var i = 0; i < 3; i++) {
    var o = { inner: {} };
    for (var j = 0; j < 50; j++) { o["a" + i + "_" + j] = j; o.inner["b" + i + "_" + j] = j; }
    out += JSON.stringify(o) + ";";
  }
  // Keys that are cut out of a large text.
  var source = "abcdefgh".repeat(400);
  for (var i = 0; i < 20; i++) { var o = {}; o[source.slice(i % 4, 5)] = i; o.x = 1; out += JSON.stringify(o) + ";"; }
  // A text stays what it was when the next one is written.
  out += kept.every((text, i) => text + "!" === expected[i]);
  var large = [];
  for (var i = 0; i < 9000; i++) large.push({ x: i, y: "text" + i });
  for (var i = 0; i < 2; i++) {
    var long = JSON.stringify(large), short = JSON.stringify({ x: 1, y: 2 });
    out += ";" + long.length + long.slice(-60) + short;
  }
  for (var n of [0, 9, 10, -1, -9, -10, 99, 100, 2147483647, -2147483648, 1073741824]) out += JSON.stringify([n, { n }]);
  out += JSON.stringify([true, false, null, , "", {}, []]);
`;

describe.each(["wasmgc", "linear"] as const)("object literals as JSON on %s", (backend) => {
  it("writes them as Node does", () => writesAsNode(LITERALS, backend, "json-plain:known-table"), 120_000);
});
