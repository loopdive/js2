// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9125: a class field is defined from its value and its attributes, without a descriptor object, and the instances of
// a class with fields are compact records. A define never asks a setter or a prototype, and a target that refuses it
// is a TypeError. Each row is checked against node.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;

const FIELDS = `"use strict";
var out = "";
function put(v) { out += String(v) + ";"; }
function show(o) { put(Object.keys(o).map((k) => k + "=" + o[k]).join()); }
function getX(o) { return o.x; }
class Vec { x = 0; y = 0; z = 0; constructor(a, b, c) { this.x = a; this.y = b; this.z = c; } len() { return this.x * this.x + this.y * this.y + this.z * this.z; } }
class Late { x = 1; constructor(a) { this.first = a; this.x = a; } }
class Implicit { x = 2; y = "text"; z; }
for (var i = 0; i < 6; i++) { show(new Vec(i, 2, 3)); show(new Late(i)); show(new Implicit()); put(getX(new Vec(i, 1, 1))); }
`;

const ROWS: readonly (readonly [string, string])[] = [
  ["instances of three classes, with and without a constructor", `put(new Vec(1, 2, 3).len());`],
  [
    "a field shadows a setter, an accessor and a read-only property of the prototypes",
    `Object.defineProperty(Vec.prototype, "x", { set(v) { put("setter" + v); }, get() { return "got"; }, configurable: true });
show(new Vec(1, 2, 3)); put(getX(new Vec(4, 5, 6)));
Object.defineProperty(Object.prototype, "y", { value: 7, writable: false, configurable: true });
show(new Implicit()); show(new Vec(1, 2, 3)); delete Object.prototype.y; delete Vec.prototype.x; show(new Vec(1, 2, 3));`,
  ],
  [
    "fields have all attributes and can be deleted, replaced and frozen",
    `var d = Object.getOwnPropertyDescriptor(new Implicit(), "z"); put(JSON.stringify(d)); put("value" in d);
var v = new Vec(1, 2, 3); delete v.x; show(v); v.x = 9; show(v); Object.freeze(v);
try { v.x = 1; } catch (e) { put(e instanceof TypeError); } show(v);`,
  ],
  [
    "names given twice, computed names, symbols and indices",
    `var n = 0; var name = () => "k" + n++; var s = Symbol("s");
class Names { x = 1; x = 2; [name()] = this.x; [name()] = "b"; [s] = 3; 7 = "seven"; "quoted key" = 4; 1 = "one"; __proto__ = 5; }
for (var i = 0; i < 3; i++) { var o = new Names(); show(o); put(o[s]); put(Object.getPrototypeOf(o) === Names.prototype); } put(n);`,
  ],
  [
    "more fields than a record holds",
    `class Wide { a0 = 0; a1 = 1; a2 = 2; a3 = 3; a4 = 4; a5 = 5; a6 = 6; a7 = 7; a8 = 8; a9 = 9; x = 10; b = 11;
constructor(v) { this.a3 = v; this.c = v; } }
for (var i = 0; i < 4; i++) { show(new Wide(i)); put(getX(new Wide(i))); }`,
  ],
  [
    "initializers read this, call methods, keep functions apart and throw",
    `class Uses { x = 1; twice = this.x * 2; m = this.sum(); f = () => this.x; g = function () {}; sum() { return this.x + this.twice; } }
var u = new Uses(), w = new Uses(); u.x = 5; put(u.f()); put(w.f()); put(u.g !== w.g); put(u.g.name); put(u.f.name); put(u.m);
var left; class Throws { x = 1; y = (left = this, missing); }
try { new Throws(); } catch (e) { put(e.name); } show(left);`,
  ],
  [
    "an initializer makes its own object refuse the next field",
    `class Sealed { x = 1; y = (Object.preventExtensions(this), 2); }
try { new Sealed(); put("made"); } catch (e) { put(e instanceof TypeError); }
class Fixed { x = 1; y = (Object.defineProperty(this, "z", { value: 1 }), 2); z = 3; }
try { new Fixed(); put("made"); } catch (e) { put(e instanceof TypeError); }`,
  ],
  [
    "private fields, and a class made by an initializer",
    `class Hidden { #p = 1; x = this.#p; y = 2; #m() { return this.#p + this.x; } bump() { this.#p++; return this.#m(); } static has(o) { return #p in o; } }
var h = new Hidden(); put(h.bump()); put(h.bump()); show(h); put(new Hidden().bump()); put(Hidden.has(h)); put(Hidden.has(new Vec(1, 2, 3)));
class Outer { x = 1; Inner = class { y = 2; a() {} b() {} c() {} d() {} e() {} f() {} g() {} h() {} static s = 3; }; z = 4; }
for (var i = 0; i < 3; i++) { var o = new Outer(); put(Object.keys(o)); put(o.x + o.z + o.Inner.s); show(new o.Inner()); }`,
  ],
  [
    "static fields and derived classes",
    `class Stat { static a = 1; static b = Stat.a + 1; static length = 9; x = Stat.b; } show(Stat); put(Stat.length); show(new Stat());
try { class P { static ["proto" + "type"] = 1; } put("made"); } catch (e) { put(e instanceof TypeError); }
class Base { x = 1; constructor() { this.seen = this.y; } } class Derived extends Base { y = this.x + 1; x = "own"; }
for (var i = 0; i < 3; i++) show(new Derived());
class Swaps { constructor(o) { return o; } } class Adds extends Swaps { x = "added"; }
show(new Adds({ x: 1, y: 2 })); put(new Adds([1]).x); put(new Adds(function () {}).x);
try { new Adds(Object.freeze({})); } catch (e) { put(e instanceof TypeError); }
new Adds(new Proxy({}, { defineProperty(t, k, d) { put(k + JSON.stringify(d)); return true; } }));`,
  ],
];

const compileWat = async (source: string): Promise<string> => {
  const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  return result.wat!;
};

describe("#9125 instances of classes with fields", () => {
  it.each(ROWS)(
    "%s",
    async (_, source) => {
      await agreesWithNode(FIELDS + source, true, runnerOptions(), freshRealmOut);
    },
    SLOW,
  );

  it.each([
    ["public fields", "x = 0; y = 0;"],
    ["a private field", "#p = 1; x = this.#p; y = 0;"],
    ["an initializer that branches", "x = i ? 1 : 2; y = i && 2;"],
    ["a class with many methods", `x = 0; y = class { ${"abcdefghijkl".replace(/./g, "$&() {} ")} };`],
  ])(
    "makes records and no descriptor object: %s",
    async (_, fields) => {
      const wat = await compileWat(FIELDS.replace("class Implicit {", `class Implicit { ${fields}`));
      expect(watFunctionNames(wat)).toContain("__create_compact_record");
      expect(watCallTargets(wat, watFunction(wat, "__construct:0"))).toContain("__create_compact_record");
      const initializer = watCallTargets(wat, watFunction(wat, "Implicit.<instance-initializer>"));
      expect(initializer).not.toContain("__ordinary_object_createNull");
    },
    SLOW,
  );
});
