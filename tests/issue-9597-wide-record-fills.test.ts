// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9597 — the assignments that a constructor starts with are one step for a new wide record. Every row makes objects with
// one of these constructors before and after something changes for its keys, and is checked against node.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;

// 128 written names give a strict program receiver layouts, and constructors chosen at run time make wide records.
const names = Array.from({ length: 128 }, (_, i) => `o.wide${i} = ${i};`).join(" ");
const PROGRAM = `"use strict";
(function (o) { ${names} delete o.wide0; })({});
var out = "", log = "";
function put(v) { out += String(v) + ";"; }
function held(f) { return f; }
function attempt(f) { try { return f(); } catch (e) { return e.name; } }
function show(o) { if (typeof o !== "object") { put(o); return; } var s = []; for (var k in o) s.push(k + "=" + String(o[k])); put(s.join()); }
function Node(kind, pos, end) { this.pos = pos; this.end = end; this.kind = kind; this.id = 0; this.flags = 0; this.parent = void 0; this.text = "t"; }
function Late(a, b) { var c = a; this.a = c; this.b = b; c = this.a + 1; this.c = c; this.d = b; this.e = a; this.f = c; b = 9; this.g = b; }
function Mixed(a) { this.a = a; this.b = 1; this.c = null; this.d = note(a); this.e = this.a; }
function Again(a) { this.a = a; this.b = 1; this.a = 2; this.c = 3; this.d = a; }
function note(v) { log += v; return log.length; }
var makers = [Node, Late, Mixed, Again];
var make = held(function (i, a, b, c) { return new (makers[i])(a, b, c); });
function each() { for (var i = 0; i < makers.length; i++) { for (var j = 0; j < 3; j++) show(attempt(function () { return make(i, j, "b" + j, 1.5); })); } }
each();
`;

// #10802 — here each assignment asks for a proxy first.
const PROXY = `var seen = new Proxy({ a: 1 }, {}); put(seen.a); Object.setPrototypeOf({ z: 1 }, Object.create(null));
`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "objects live on after the constructor",
    `var a = make(0, 1, 2, 3), b = make(0, 4, 5, 6); a.pos = 7; a.more = 8; delete b.end; b.end = 9; show(a); show(b);
var many = held(function (o) { ${Array.from({ length: 24 }, (_, i) => `o.m${i} = ${i};`).join(" ")} return o; });
for (var i = 0; i < 4; i++) { show(many(make(0, i, i, i))); show(many(make(1, i, i, i))); }
var f = Object.freeze(make(0, 1, 2, 3)); put(attempt(function () { f.pos = 1; return "wrote"; })); show(f); put(log);`,
  ],
  [
    "a prototype gets a setter, a constant or a value for one of the keys, and loses it again",
    `var key = { set: function (v) { log += "set" + v; }, get: function () { return "got"; }, configurable: true };
["pos", "id", "text"].forEach(function (k) {
  Object.defineProperty(Node.prototype, k, key); each();
  Object.defineProperty(Node.prototype, k, { value: "const", writable: false, configurable: true }); each();
  Object.defineProperty(Node.prototype, k, { value: "base", writable: true, configurable: true }); each();
  delete Node.prototype[k]; each();
  Object.defineProperty(Object.prototype, k, key); each(); delete Object.prototype[k]; each();
}); put(log);`,
  ],
  [
    "a prototype gets a plain value for a key and turns it into a constant or a setter later",
    `var setter = { set: function (v) { log += "set" + v; }, get: function () { return "got"; }, configurable: true };
function One(a) { this.pos = a; this.end = 2; this.kind = 3; }
function Two(a) { this.pos = a; this.end = 2; this.kind = 3; }
function Three(a) { this.pos = a; this.end = 2; this.kind = 3; }
makers.push(One, Two, Three); each(); each();
One.prototype.pos = "base"; each(); Object.defineProperty(One.prototype, "pos", { writable: false }); each();
Two.prototype.end = "base"; each(); Object.defineProperty(Two.prototype, "end", setter); each();
Three.prototype.pos = "base"; each(); Object.freeze(Three.prototype); each();
Object.prototype.end = "base"; each(); Object.defineProperty(Object.prototype, "end", setter); each(); put(log);`,
  ],
  [
    "constructors with more keys than one step takes",
    `${[19, 23, 24, 30]
      .map(
        (n) =>
          `makers.push(function (a) { ${Array.from({ length: n }, (_, i) => `this.k${i} = ${i % 3 ? i : "a"};`).join(" ")} });`,
      )
      .join("\n")} each(); each();
Object.defineProperty(Object.prototype, "k20", { set: function (v) { log += "k" + v; }, configurable: true }); each(); put(log);`,
  ],
  [
    "another prototype, for the constructor or above it",
    `Object.setPrototypeOf(Node.prototype, { set flags(v) { log += "flags" + v; } }); each(); put(log);
Object.setPrototypeOf(Node.prototype, null); put(Object.keys(make(0, 1, 2, 3)).join());
Node.prototype = { set kind(v) { log += "kind" + v; } }; each(); put(log);
Node.prototype = {}; each(); Node.prototype = Late.prototype; each(); each();`,
  ],
  [
    "receivers that are no new objects",
    `var again = make(0, 1, 2, 3); Node.call(again, 4, 5, 6); show(again);
var literal = { end: 1 }; Node.call(literal, 4, 5, 6); show(literal);
var partial = make(2, 5); Late.call(partial, 1, 2); show(partial);
var empty = {}; Node.call(empty, 4, 5, 6); show(empty);
var sealed = Object.preventExtensions({}); put(attempt(function () { return Node.call(sealed, 1, 2, 3); })); show(sealed);
function Locked(a) { if (a > 4) Object.preventExtensions(this); this.pos = a; this.end = 1; this.kind = 2; }
makers.push(Locked); each(); [4, 5, 6].forEach(function (v) { put(attempt(function () { return make(4, v); })); });
function Quiet(a) { try { if (a > 4) Object.preventExtensions(this); this.pos = a; this.end = 1; this.kind = 2; } catch (e) { log += e.name; } }
makers.push(Quiet); each(); [4, 5, 6].forEach(function (v) { show(make(5, v)); }); put(log);
[undefined, null, 5, "text"].forEach(function (v) { put(attempt(function () { return Node.call(v, 1, 2, 3); })); });
function Sub(a) { Node.call(this, a, 1, 2); this.own = a; } Sub.prototype = Object.create(Node.prototype); makers.push(Sub); each(); each();`,
  ],
];

const PROXY_ROWS: typeof ROWS = [
  ...ROWS,
  [
    "a proxy as the receiver or as a prototype",
    `var traps = { set: function (t, k, v, r) { log += k + v; return Reflect.set(t, k, v, r); },
  defineProperty: function (t, k, d) { log += "define" + k; return Reflect.defineProperty(t, k, d); } };
var target = {}; Node.call(new Proxy(target, traps), 1, 2, 3); show(target); put(log); log = "";
each(); Object.setPrototypeOf(Node.prototype, new Proxy({}, traps)); each(); put(log); log = "";
Object.setPrototypeOf(Node.prototype, Object.prototype); each(); put(log); log = "";
Node.prototype = new Proxy({}, traps); each(); each(); put(log); log = "";
Node.prototype = {}; each(); Object.setPrototypeOf(Node.prototype, Object.create(new Proxy({}, traps))); each(); put(log);`,
  ],
];

describe("#9597 the first assignments of a constructor in one step", () => {
  it.each(ROWS)(
    "%s",
    async (_, source) => agreesWithNode(PROGRAM + source, false, runnerOptions(), freshRealmOut),
    SLOW,
  );

  it.each(PROXY_ROWS)(
    "beside a proxy: %s",
    async (_, source) => agreesWithNode(PROGRAM + PROXY + source, false, runnerOptions(), freshRealmOut),
    SLOW,
  );

  it(
    "only runs of three keys and more without effects are filled, in programs with wide records only",
    async () => {
      const fillersOf = async (source: string, name: string) => {
        const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
        expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
        const functions = watFunctionNames(result.wat!);
        const calls = [...watFunction(result.wat!, name).matchAll(/call (\d+)/g)].map(
          ([, index]) => functions[+index!],
        );
        return calls.filter((called) => called?.startsWith("__fill_wide_record"));
      };
      expect(await fillersOf(PROGRAM, "Node")).toEqual([expect.stringMatching(/^__fill_wide_record(_(\d+|x)){7}$/)]);
      expect(await fillersOf(PROGRAM + PROXY, "Node")).toEqual([
        expect.stringMatching(/^__fill_wide_record(_(\d+|x)){7}$/),
      ]);
      expect(await fillersOf(PROGRAM, "Mixed")).toEqual([expect.stringMatching(/^__fill_wide_record(_(\d+|x)){3}$/)]);
      expect(await fillersOf(PROGRAM, "Late")).toEqual([]);
      expect(await fillersOf(PROGRAM.replace(names, ""), "Node")).toEqual([]);
    },
    SLOW,
  );
});
