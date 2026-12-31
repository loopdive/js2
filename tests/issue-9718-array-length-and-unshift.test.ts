// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const PROGRAM = `var out = "";
function put(v) { out += String(v) + ";"; }
function attempt(f) { try { return String(f()); } catch (e) { return e.name; } }
function show(a) { put(a.length + ":" + Object.keys(a).join() + ":" + Array.prototype.join.call(a, "|")); }
function keep(a, n) { "use strict"; a.length = n; return a.length; }
function loose(a, n) { a.length = n; return a.length; }
function first(a, v) { return a.unshift(v); }
`;
const ROWS: readonly (readonly [string, string])[] = [
  [
    "a length that the array has, a shorter and a longer one",
    `var a = [1, 2, 3]; [3, 3, 2, 5, 5, "5", 5.5, -1, 4294967296, 0, 0, -0, null, undefined, NaN, true, 70000, 70000].forEach(function (n) { put(attempt(function () { return keep(a, n); })); });
a.length = 2; show(a); a.push(7); show(a); var n = 3; put(keep(a, { valueOf: function () { return n; } })); show(a);`,
  ],
  [
    "a length that can not be written",
    `var f = Object.freeze([1, 2]), w = Object.defineProperty([1, 2], "length", { writable: false }), s = Object.seal([1, 2]), p = Object.preventExtensions([1, 2]);
[f, w, s, p].forEach(function (a) { [2, 1, 3].forEach(function (n) { put(attempt(function () { return keep(a, n); })); put(attempt(function () { return loose(a, n); })); show(a); }); });`,
  ],
  [
    "a length of other receivers",
    `var log = []; var o = { set length(v) { log.push(v); }, get length() { return 4; } }; put(loose(o, 4)); put(loose({ length: 2 }, 2)); put(loose(Object.create([1, 2]), 2)); put(attempt(function () { return keep("ab", 2); }));
put(attempt(function () { return keep(null, 1); })); put(attempt(function () { return keep(function (a) {}, 1); })); class List extends Array {} var l = new List(); l.push(1); put(keep(l, 1)); (function () { put(loose(arguments, 2)); })(1, 2);
var p = new Proxy([1, 2], { set: function (t, k, v, r) { log.push(String(k)); return Reflect.set(t, k, v, r); }, defineProperty: function (t, k, d) { log.push("define " + String(k)); return Reflect.defineProperty(t, k, d); } }); put(keep(p, 2)); put(first(p, 0)); put(log.join());
var other = [1, 2]; put(Reflect.set([1], "length", 2, other)); put(Reflect.set([1, 2], "length", 2, {})); put(other.length); put(attempt(function () { return keep(new Uint8Array(2), 2); }));`,
  ],
  [
    "unshift of one value, of none and of several",
    `var a = []; for (var i = 0; i < 40; i++) put(first(a, i)); show(a); put(a.unshift()); put(a.unshift(1, 2)); show(a); a.pop(); a.shift(); put(first(a, undefined)); put(first(a, a) === a.length); a[0] = "self"; show(a);
var q = [1, 2, 3], n = 0; while (q.length && n++ < 20) { var v = q.pop(); if (v > 1) q.unshift(v - 1); put(v); } put(first([1, 2], [3])); put([1, 2].unshift.length); put(first.call(null, ["x"], "y"));`,
  ],
  [
    "unshift where elements, prototypes or the array itself forbid the short way",
    `var h = [, 1, , 2]; put(first(h, 0)); show(h); [Object.freeze([1]), Object.seal([1]), Object.preventExtensions([1]), Object.defineProperty([1], "length", { writable: false })].forEach(function (a) { put(attempt(function () { return first(a, 0); })); show(a); });
var g = [1, 2]; Object.defineProperty(g, 1, { get: function () { return "got"; }, configurable: true }); put(attempt(function () { return first(g, 0); })); show(g); var m = [1]; m.name = "n"; put(first(m, 0)); show(m); put(m.name);
var like = { length: 2, 0: "a", 1: "b" }; put(Array.prototype.unshift.call(like, "c")); show(like); class List extends Array {} var l = List.of(1, 2); put(first(l, 0)); show(l); put(l instanceof List); var o = [1]; o.unshift = function (v) { return "own " + v; }; put(first(o, 5));
var seen = []; Object.defineProperty(Array.prototype, 2, { set: function (v) { seen.push(v); }, get: function () { return "proto"; }, configurable: true }); var x = [1, 2]; put(first(x, 0)); put(x.length); put(x[2]); put(seen.join()); delete Array.prototype[2]; put(first(x, 9)); show(x);
Array.prototype.unshift = function () { return "replaced"; }; put(first([1], 0));`,
  ],
];
describe("#9718 the length of an array and unshift", () => {
  it.each(ROWS)(
    "%s",
    async (_, source) => agreesWithNode(PROGRAM + source, false, runnerOptions(), freshRealmOut),
    SLOW,
  );
  it(
    "takes the short ways",
    async () => {
      const { wat } = await compileAfterRpc(PROGRAM + "keep([1], 1); first([1], 0);", {
        ...runnerOptions(),
        emitWat: true,
      });
      expect(wat).toContain("__write_array_length");
      expect(wat).toContain("js.object.try-array-unshift-one");
    },
    SLOW,
  );
});
