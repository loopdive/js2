// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9448 — in a program with receiver layouts, whose constructors the compact records do not know, the objects of
// constructors are wide records: a shape and an array of values. Every row does something a shape cannot say, or that a
// remembered shape must not miss, and is checked against node.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;

// 128 written names give a strict program receiver layouts. The constructors are chosen at run time, as the nodes of
// TypeScript's own compiler are.
const names = Array.from({ length: 128 }, (_, i) => `o.wide${i} = ${i};`).join(" ");
const PROGRAM = `"use strict";
(function (o) { ${names} })({});
var out = "";
function put(v) { out += String(v) + ";"; }
function held(f) { return f; }
function attempt(f) { try { return String(f()); } catch (e) { return e.name; } }
function Node(kind, pos, end) {
  this.pos = pos; this.end = end; this.kind = kind; this.id = 0; this.flags = 0; this.mod = 0; this.trans = 0;
  this.parent = undefined; this.original = undefined; this.emitNode = undefined;
}
Node.prototype.width = function () { return this.end - this.pos; };
function Token(kind, pos, end) { this.pos = pos; this.end = end; this.kind = kind; this.id = 0; this.parent = undefined; }
var makers = { node: function () { return Node; }, token: function () { return Token; } };
function make(which, kind, pos, end) { return new (makers[which]())(kind, pos, end); }
function show(o) { var s = []; for (var k in o) s.push(k + "=" + (typeof o[k] === "function" ? "f" : o[k])); put(s.join()); }
var n = make("node", 1, 2, 5), t = make("token", 6, 7, 9);
`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "keys are read, written and added in different orders",
    `for (var i = 0; i < 40; i++) {
  var o = make(i % 3 ? "node" : "token", i, i, i + 3);
  if (i % 2) o.name = "n" + i;
  o.modifiers = i; if (i % 5 === 0) o.name = null;
  o.flags |= 4; o.parent = t; o.pos += 2;
  put([o.kind, o.pos, o.name, o.modifiers, o.flags, o.missing, o.width ? o.width() : "none"].join());
}
show(n); show(t); put(Object.keys(o).join());`,
  ],
  [
    "a key is deleted, and comes back behind the others",
    `delete n.kind; put("kind" in n); put(n.kind); n.kind = 8; show(n); put(make("node", 1, 2, 3).kind);`,
  ],
  [
    "an object is frozen, sealed or closed",
    `Object.freeze(n); put(attempt(function () { n.pos = 50; })); put(attempt(function () { n.more = 1; }));
put(n.pos); put(n.more); put(Object.isFrozen(n));
Object.preventExtensions(t); t.pos = 50; put(attempt(function () { t.more = 1; })); put(t.pos); put(t.more); put(Object.isExtensible(t));
var s = Object.seal(make("node", 1, 2, 3)); put(attempt(function () { return delete s.pos; })); s.pos = 4; put(s.pos);`,
  ],
  [
    "a property gets other attributes",
    `Object.defineProperty(n, "pos", { value: 1, writable: false }); put(attempt(function () { n.pos = 9; })); put(n.pos);
Object.defineProperty(n, "end", { get: function () { return this.pos + 30; } }); put(n.end); put(n.width());
Object.defineProperty(t, "hidden", { value: 3, enumerable: false }); show(t); put(t.hidden);
put(JSON.stringify(Object.getOwnPropertyDescriptor(make("node", 1, 2, 3), "kind")));`,
  ],
  [
    "the prototype gets a setter, a constant and a value for a key that objects added before",
    `var add = held(function (o, v) { o.late = v; return o.late + "/" + o.hasOwnProperty("late"); });
for (var i = 0; i < 4; i++) put(add(make("node", i, 1, 2), i));
Object.defineProperty(Node.prototype, "late", { set: function (v) { this.pos = v * 2; }, get: function () { return "got" + this.pos; }, configurable: true });
put(add(make("node", 1, 1, 2), 21)); put(add(make("token", 1, 1, 2), 22));
Object.defineProperty(Node.prototype, "late", { value: "const", writable: false, configurable: true });
put(attempt(function () { return add(make("node", 1, 1, 2), 5); }));
Object.defineProperty(Node.prototype, "late", { value: "base", writable: true, configurable: true });
put(make("node", 1, 1, 2).late); put(add(make("node", 1, 1, 2), 6));
delete Node.prototype.late; put(add(make("node", 1, 1, 2), 7));
Object.defineProperty(Object.prototype, "late", { set: function (v) { this.end = v; }, configurable: true });
put(add(make("node", 1, 1, 2), 8)); delete Object.prototype.late; put(add(make("node", 1, 1, 2), 9));`,
  ],
  [
    "an object gets another prototype than its shape knows",
    `var set = held(function (o) { o.extra = 1; return Object.keys(o).length + ":" + o.pos; });
var base = { width: function () { return "other"; } };
var trap = {}; Object.defineProperty(trap, "extra", { set: function (v) { this.pos = "trapped"; } });
for (var i = 0; i < 6; i++) { var o = make("node", 1, 2, 3); Object.setPrototypeOf(o, i % 2 ? base : trap); put(set(o)); put(typeof o.width); }
put(set(make("node", 1, 2, 3))); put(set(n));
Object.setPrototypeOf(t, null); put(t.pos); t.pos = 3; t.toString2 = 4; put(t.pos + t.toString2); put(t.hasOwnProperty);`,
  ],
  [
    "a record is the prototype of others",
    `function Child() { this.own = 1; this.two = 2; } Child.prototype = n;
var pick = [Child, Token]; var c = new (pick[0])(); put(c.pos); put(c.width()); c.pos = 11; put(n.pos); put(c.pos); put(c.width());
n.fresh = "f"; put(c.fresh); show(c); delete n.end; put(c.end);`,
  ],
  [
    "names are computed, are numbers, or are symbols",
    `var key = held(function (a, b) { return a + b; });
put(n[key("ki", "nd")]); n[key("ki", "nd")] = 77; put(n.kind); n[key("bra", "nd")] = 1; put(n.brand); put(n["bra" + "nd"]);
t[2] = "two"; t[1] = "one"; t.z = 1; show(t); put(t[1] + t["2"]);
var sym = Symbol("s"), u = make("node", 1, 2, 3); u[sym] = 5; put(u[sym]); put(u[Symbol.iterator]); show(u); put(Object.getOwnPropertySymbols(u).length);`,
  ],
  [
    "one object gets a hundred keys, and one place makes a hundred shapes",
    `for (var i = 0; i < 100; i++) n["k" + i] = i;
var sum = 0; for (var i = 0; i < 100; i++) sum += n["k" + i]; put(sum); put(Object.keys(n).length); put(n.pos); show(n);
for (var i = 0; i < 100; i++) { var o = make("token", i, i, i); o["only" + i] = i; put(o["only" + i] + o.kind + Object.keys(o).length); }`,
  ],
  [
    "a hundred prototypes",
    `function maker(i) { function F(a) { this.a = a; this.b = i; } F.prototype.name = function () { return "F" + i + this.a + this.b; }; return F; }
for (var i = 0; i < 100; i++) { var F = maker(i), o = new F(1), p = new F(2); p.c = 3; put(o.name() + p.name() + p.c + (o instanceof F)); }`,
  ],
  [
    "objects are copied, compared and written as text",
    `put(JSON.stringify(n)); var c = Object.assign({}, n, t); show(c); show(Object.assign(make("node", 1, 2, 3), { pos: 4, more: 5 }));
put(n === n); put(n == t); put(n + ""); put(n.constructor === Node); put(n instanceof Node); put(t instanceof Node);
n.valueOf = function () { return 42; }; put(n + 1);`,
  ],
  [
    "a value of an own property is null, undefined or the object itself",
    `n.parent = null; put(n.parent); n.parent = undefined; put(n.parent); put("parent" in n); n.self = n; put(n.self.self.pos);`,
  ],
];

describe("#9448 wide records", () => {
  it.each(ROWS)(
    "%s",
    async (_, source) => agreesWithNode(PROGRAM + source, false, runnerOptions(), freshRealmOut),
    SLOW,
  );

  it(
    "a class hierarchy with fields, accessors and private names",
    async () => {
      const source = `${PROGRAM}
class A { #secret = 5; x = 1; static made = 0; constructor(y) { this.y = y; A.made++; } get both() { return this.x + this.y + this.#secret; } set both(v) { this.#secret = v; } }
class B extends A { x = 10; z = 3; constructor() { super(4); this.last = this.z; } get z2() { return super.both + this.z; } }
var classes = [A, B];
for (var i = 0; i < 6; i++) { var o = new (classes[i % 2])(i); put(o.both); o.both = i; put(o.both); put(o.z2); show(o); }
put(A.made);`;
      await agreesWithNode(source, false, runnerOptions(), freshRealmOut);
    },
    SLOW,
  );

  it(
    "only a program with receiver layouts and unknown constructors holds them",
    async () => {
      const holds = async (source: string) => {
        const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
        expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
        return watFunctionNames(result.wat!).includes("__create_wide_record");
      };
      expect(await holds(PROGRAM)).toBe(true);
      expect(await holds(PROGRAM.replace(names, ""))).toBe(false);
    },
    SLOW,
  );
});
