// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9204 — `test` and `exec` of a RegExp with the realm's own methods run without a look-up. The rows compare with node.
import { describe, expect, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";

const SLOW = 300_000;

const PRELUDE = `var out = "", log = "";
function put(v) { out += JSON.stringify(v, function (k, x) { return x === undefined ? "undefined" : x; }) + log + ";"; log = ""; }
function both(r, s) {
  try { put(r.test(s)); } catch (e) { put("!" + e.name); }
  try { put(r.exec(s)); } catch (e) { put("!" + e.name); }
}
`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "subjects of every kind",
    `var kinds = ["a1", "", 1, NaN, null, undefined, true, ["a", 1], { toString: function () { log += "t"; return "xa1"; } }];
for (var i = 0; i < kinds.length; i++) { both(/a?1/, kinds[i]); both(/(n)(u)?/g, kinds[i]); }
try { /a/.test({ toString: function () { throw new RangeError("r"); } }); } catch (e) { put(e.name); }
put(/undefined/.test()); put(/undefined/.exec()); put(/a/.test("a", "b")); put(/a/.exec("a", put(1)));`,
  ],
  [
    "receivers that are no plain RegExp",
    `var own = { test: function (s) { return "own" + s; }, exec: function (s) { return this === own; } };
both(own, "a"); both("text", "a"); both(5, "a"); both(null, "a"); both(undefined, "a"); both({}, "a"); both([], "a");
both({ test: 1, exec: RegExp.prototype.exec }, "a"); both(Object.create(/a/), "a"); both(RegExp.prototype, "a");
class Named extends RegExp { exec(s) { log += "e"; return super.exec(s); } } both(new Named("a"), "ba");`,
  ],
  [
    "lastIndex",
    `var r = /a/g; both(r, "aaa"); put(r.lastIndex); both(r, "aaa"); put(r.lastIndex);
var y = /a/y; both(y, "ab"); put(y.lastIndex); y.lastIndex = 1; both(y, "ba"); put(y.lastIndex);
for (var at of [-1, 1.5, "1", NaN, 9, null, -0, 5000000000, { valueOf: function () { log += "v"; return 1; } }]) {
  for (var q of [/a/, /a/g, /a/y]) { q.lastIndex = at; both(q, "aaa"); put(typeof q.lastIndex + q.lastIndex); }
}
var f = Object.freeze(/a/g); both(f, "a"); both(f, "b"); var w = /a/g; Object.defineProperty(w, "lastIndex", { writable: false }); both(w, "a");`,
  ],
  [
    "arguments that change the RegExp",
    `function change(r, how) { return function () { how(r); return "ba"; }; }
var ways = [
  function (r) { r.test = r.exec = function () { log += "o"; return null; }; },
  function (r) { r.exec = function () { log += "x"; return null; }; },
  function (r) { r.lastIndex = 2; },
  function (r) { r.other = 1; },
  function (r) { Object.setPrototypeOf(r, { test: function () { return "p"; }, exec: function () { return "p"; } }); },
  function (r) { delete r.lastIndex; r.compile("x"); },
];
for (var how of ways) {
  var a = /a/g, b = /a/g, first = change(a, how), second = change(b, how);
  try { put(a.test(first())); } catch (e) { put("!" + e.name); }
  try { put(b.exec(second())); } catch (e) { put("!" + e.name); }
  put(a.lastIndex); put(b.lastIndex);
}
var order = {}; Object.defineProperty(order, "test", { get: function () { log += "g"; return function (v) { return v; }; } });
function arg() { log += "a"; return 7; } put(order.test(arg()));`,
  ],
  [
    "a changed prototype",
    `var r = /a/; function swap() { RegExp.prototype.test = function () { log += "n"; return 3; }; return "a"; }
put(r.test("a")); put(r.test(swap())); put(r.test("a")); put(/a/.exec("ba").index);
RegExp.prototype.exec = function () { log += "x"; return { index: 9 }; }; put(/a/.exec("ba").index); put(r.test("a"));`,
  ],
];

describe("#9204 calls of test and exec", () => {
  it.each(ROWS)(
    "%s",
    async (_name, body) => void (await agreesWithNode(PRELUDE + body, true, runnerOptions(), freshRealmOut)),
    SLOW,
  );

  it(
    "take the short way, with the method's value from before the argument",
    async () => {
      const source = `var words = ["a", "b"], out = 0; for (var i = 0; i < 2; i++) { if (/a/.test(words[i])) out++; if (/b/.exec(words[i])) out++; }`;
      const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
      expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
      for (const helper of ["own-regexp-method", "try-regexp-test", "regexp-start"])
        expect(result.wat).toContain(`js.object.${helper}`);
    },
    SLOW,
  );
});
