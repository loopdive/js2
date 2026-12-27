// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const names = Array.from({ length: 128 }, (_, i) => `o.wide${i} = ${i};`).join(" ");
const PROGRAM = `"use strict";
(function (o) { ${names} delete o.wide0; })({});
var out = "", log = 0;
function put(v) { out += String(v) + ";"; }
function held(f) { return f; }
function attempt(f) { try { return String(f()); } catch (e) { return e.name; } }
function AB() { this.a = 1; this.b = 2; }
function BA() { this.b = 3; this.a = 4; }
var makers = [AB, BA];
function make(i) { return new (makers[i])(); }
function show(o) { var s = []; for (var k in o) s.push(k + "=" + o[k]); put(s.join() + ":" + Object.getOwnPropertyNames(o).join() + ":" + o.length); }
var node = held(function (o, v) { o.pos = v; o.end = v + 1; o.comma = !v; o.flags = v * 2; return o; });
var setPos = held(function (o, v) { o.pos = v; return o.pos; });
var getPos = held(function (o) { return o.pos; });
function p(o, v) { put(attempt(function () { return setPos(o, v); })); show(o); put(getPos(o)); }
for (var i = 0; i < 6; i++) { show(node([], i)); show(node([1, 2, 3], i)); show(node(make(i % 2), i)); p([i], i); }
`;
const ROWS: readonly (readonly [string, string])[] = [
  [
    "an array takes no key any more, or not this one",
    `p(Object.freeze(node([1], 1)), 7); p(Object.seal(node([1], 1)), 8); p(Object.preventExtensions(node([1], 1)), 9);
p(Object.freeze([1]), 7); p(Object.seal([1]), 8); p(Object.preventExtensions([1]), 9);
var o = [1]; Object.defineProperty(o, "pos", { value: 5 }); p(o, 1); show(node([2], 4));
o = [1]; Object.defineProperty(o, "pos", { set: function (v) { log = v; }, get: function () { return -log; }, configurable: true }); p(o, 5); put(log);
delete o.pos; p(o, 6); delete o.pos; put(getPos(o)); o.end = 1; p(o, 7); p([], 3);`,
  ],
  [
    "a prototype gets a setter, a constant or a value",
    `var key = { set: function (v) { log = v; }, get: function () { return "got" + log; }, configurable: true };
[Array.prototype, Object.prototype].forEach(function (q) {
Object.defineProperty(q, "pos", key); p([1], 21); put(log);
Object.defineProperty(q, "pos", { value: "const", writable: false, configurable: true }); p([1], 5);
Object.defineProperty(q, "pos", { value: "base", writable: true, configurable: true }); put(getPos([])); p([1], 6);
delete q.pos; put(getPos([])); p([1], 7); });
var o = [1]; Object.setPrototypeOf(o, { set pos(v) { log = v + 9; } }); p(o, 1); put(log);
o = [1]; Object.setPrototypeOf(o, null); put(attempt(function () { return setPos(o, 3); }));
Object.setPrototypeOf(Array.prototype, { __proto__: Object.prototype, set pos(v) { log = v + 200; } }); p([1], 4); put(log);
Object.setPrototypeOf(Array.prototype, Object.prototype); p([1], 5);`,
  ],
  [
    "subclass",
    `class List extends Array {} p(new List(), 1); class Own extends Array { set pos(v) { log = v; } get pos() { return "own" + log; } } p(new Own(), 2);`,
  ],
  ["holes", `p([, 1], 3); p(new Array(5000), 4);`],
  ["match", `var m = "abc".match(/b/); put(setPos(m, 5)); put(getPos(m)); put(Object.keys(m));`],
  ["arguments", `(function () { p(arguments, 6); })(1, 2);`],
  ["typed", `p(new Uint8Array(2), 7);`],
  ["proto", `put(setPos(Array.prototype, 9)); put(getPos([])); delete Array.prototype.pos; p([1], 2);`],
  [
    "elements and length keep working beside named keys, and many keys",
    `var o = node([1, 2], 1); o.push(3); o[5] = 6; o.pos = 4; o.length = 2; show(o); o["1"] = 9; o["01"] = 8; o.length = 0; show(o);
var many = held(function (o) { ${Array.from({ length: 24 }, (_, i) => `o.m${i} = ${i};`).join(" ")} return o; });
show(many([1])); show(many([])); show(many(make(0)));
var len = held(function (o, v) { o.length = v; return o.length; }); put(len([1, 2, 3], 1)); put(attempt(function () { return len([], -1); }));
put(attempt(function () { return len(Object.freeze([1]), 0); }));
put(JSON.stringify(node([1, 2], 3))); put(JSON.stringify(Object.entries(node([1, 2], 3)))); put(node([1], 1).concat([2]).pos);
var c = node([1], 1); for (var i = 0; i < 20; i++) { delete c.pos; c.pos = i; delete c.end; c.end = i; } show(c);
function fresh(i) { return node([i], i); } for (var i = 0; i < 50; i++) { var f = fresh(i); f.pos += 1; f.pos++; put(f.pos + f.end + f.flags); }`,
  ],
  [
    "reads from functions, built-ins, literals and values of other kinds",
    `var proto = held(function (o) { return o.prototype; }), isA = held(function (o) { return o.isArray; }), nm = held(function (o) { return o.name; });
function F() {} var arrow = () => 1; class K { static isArray() { return 1; } static name = "own"; }
[F, arrow, K, Array, Array.isArray, F.bind(null), { prototype: 5 }, make(0), "s", 4].forEach(function (f) {
  put(typeof proto(f)); put(typeof isA(f)); put(nm(f)); put(proto(f) === f.prototype); });
var before = proto(F); F.prototype = { z: 1 }; put(proto(F) === before); put(proto(F).z); F.isArray = 3; put(isA(F)); delete F.isArray; put(isA(F));
Object.defineProperty(F, "isArray", { get: function () { return "g" + (this === F); }, configurable: true }); put(isA(F));
Object.defineProperty(F, "name", { value: "renamed" }); put(nm(F)); delete arrow.name; put(nm(arrow));
var keep = Array.isArray; Array.isArray = 7; put(isA(Array)); delete Array.isArray; put(isA(Array)); Array.isArray = keep; put(isA(Array)([]));
put(attempt(function () { return proto(null); })); put(attempt(function () { return isA(undefined); }));
var lit = { pos: 1, get end() { return 4; } }; put(getPos(lit)); delete lit.pos; put(getPos(lit)); lit.pos = 3; put(getPos(lit)); put(getPos(Object.create(lit)));
for (var i = 0; i < 40; i++) { var big = {}; for (var j = 0; j < i; j++) big["k" + j] = j; big.pos = i; delete big.k1; put(getPos(big)); }`,
  ],
];
/** A program that names Proxy has no wide records: these answers come from the general operations. */
const WITH_PROXY = `var lit = { pos: 1 };
put(attempt(function () { return setPos(new Proxy([1], { set: function (t, k, v) { log = k + v; t[k] = v; return true; } }), 8); })); put(log);
put(getPos(new Proxy(lit, { get: function (t, k) { return "trap" + k; } }))); put(getPos(new Proxy([1], {})));`;
const agrees = (source: string) => agreesWithNode(PROGRAM + source, false, runnerOptions(), freshRealmOut);
describe("arrays with named keys", () => {
  it.each(ROWS)(
    "%s",
    async (_, source) => {
      const { wat, errors } = await compileAfterRpc(PROGRAM + source, { ...runnerOptions(), emitWat: true });
      expect(errors.filter((error) => error.severity !== "warning")).toEqual([]);
      expect(wat).toContain("$__write_array_key");
      expect(wat).toContain("$__read_wide_key");
      await agrees(source);
    },
    SLOW,
  );
  it("proxies", () => agrees(WITH_PROXY), SLOW);
});
