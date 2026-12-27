// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10189: the quick read of a property goes up the whole chain of ordinary objects. What it finds, and that it finds
// nothing, is what JavaScript answers, whichever object on the way has, gets, hides or loses the property.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunction } from "./helpers/wat-functions.js";

const SLOW = 300_000;

const PRELUDE = `"use strict";
var out = "";
function put(v) { out += typeof v + String(v) + ";"; }
function m(o) { return o.m; }
function at(o, k) { return o[k]; }
function chain(levels) { var o = {}; for (var i = 0; i < levels; i++) o = Object.create(o); return o; }
function up(o, n) { while (n-- > 0) o = Object.getPrototypeOf(o); return o; }
`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "a property on each level, hidden, deleted and turned into an accessor",
    `var o = chain(4);
put(m(o));
for (var level = 5; level >= 0; level--) { up(o, level).m = "at" + level; put(m(o)); put(at(o, "m")); }
for (level = 0; level < 5; level++) { delete up(o, level).m; put(m(o)); }
up(o, 5).m = undefined; put(m(o)); put("m" in o); delete up(o, 5).m;
Object.defineProperty(up(o, 3), "m", { get: function () { return this === o ? "own this" : "other"; }, configurable: true });
put(m(o)); put(m(up(o, 1)));
Object.defineProperty(up(o, 2), "m", { set: function () {}, configurable: true }); put(m(o));
delete up(o, 2).m; put(at(o, "m")); delete up(o, 3).m; put(m(o));`,
  ],
  [
    "classes that extend others",
    `class A { constructor() { this.own = 1; } m() { return "A" + this.own; } get g() { return this.own + 1; } static s() { return "s"; } }
class B extends A { n() { return "B"; } }
class C extends B { m() { return "C" + super.m(); } }
class D extends C {}
[new A(), new B(), new C(), new D()].forEach(function (o) {
  put(typeof m(o)); put(o.m()); put(typeof o.n); put(o.g); put(at(o, "missing")); put(typeof o.hasOwnProperty); put(o.constructor.name);
});
B.prototype.m = function () { return "new"; }; put(new D().m()); put(new B().m());
Object.setPrototypeOf(C.prototype, { m: function () { return "moved"; } }); put(new D().m()); put(new D().n);
put(typeof D.s); put(at(D, "missing"));`,
  ],
  [
    "parents that are no plain objects",
    `var keys = ["0", "1", 0, 1, 7, "length", "m", "size", "name", "message", "toString", "valueOf", "missing", "-0", "1.5"];
[ new String("ab"), [5, 6], new Uint8Array([7, 8]), new Map([[1, 2]]), new Date(5), new Error("e"), /x/g, new Number(3),
  function named(a, b) {}, Object.create(null), new Proxy({ m: "target" }, { get: function (t, k, r) { return "p" + String(k); } }),
  (function () { return arguments; })(1, 2), JSON, Math ].forEach(function (parent, at0) {
  for (var depth = 0; depth < 3; depth++) {
    var o = parent;
    for (var i = 0; i < depth; i++) o = Object.create(o);
    keys.forEach(function (k) { var v; try { v = at(o, k); } catch (e) { v = e.name; } put(typeof v === "function" ? "f" + v.name : v); });
    try { put(m(o)); } catch (e) { put(e.name); }
  }
});`,
  ],
  [
    "chains without Object.prototype",
    `var root = Object.create(null), mid = Object.create(root), o = Object.create(mid);
put(m(o)); put(typeof o.toString); put(at(o, "hasOwnProperty"));
root.m = 1; put(m(o)); mid.m = 2; put(m(o)); delete mid.m; delete root.m; put(m(o));
Object.setPrototypeOf(root, { m: "late" }); put(m(o)); put(typeof o.toString);
Object.setPrototypeOf(o, null); put(m(o));`,
  ],
  [
    "keys whose slots collide, and keys made at run time",
    `var o = chain(3), names = [];
for (var i = 0; i < 60; i++) { names.push("added" + i); up(o, i % 5)["added" + i] = i; }
names.forEach(function (name) { put(at(o, name)); });
put(o.added5); put(o.added32); put(o.added87); put(o.added99);
for (i = 0; i < 60; i += 3) delete up(o, i % 5)["added" + i];
names.forEach(function (name) { put(at(o, name)); });
put(at(o, "add" + "ed" + 7)); put(at(o, Symbol.iterator)); put(at(o, "__proto__") === up(o, 1));
for (i = 0; i < 60; i++) delete up(o, i % 5)["added" + i];`,
  ],
];

describe("#10189 reads up the chain", { timeout: SLOW }, () => {
  it.each(ROWS)("%s", (_name, body) => agreesWithNode(PRELUDE + body, true, runnerOptions(), freshRealmOut));

  it("the quick read is a loop over the chain", async () => {
    const source = `class A { m() {} } class B extends A {} class C extends B {}
var out = "" + [new C(), { a: 1 }].map(function (o) { return typeof o.m; });`;
    const { errors, wat } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
    expect(errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
    const read = watFunction(wat!, "__get_with_property_read_base");
    // The proof that a table lacks a key is a loop of its own, here inside of the one that goes up.
    const depths = [...read.matchAll(/^( *)\(?loop\b/gm)].map(([, indent]) => indent!.length);
    expect(depths.length).toBeGreaterThanOrEqual(3);
    expect(new Set(depths).size).toBeGreaterThan(1);
  });
});
