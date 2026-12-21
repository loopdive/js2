// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8336 — on the standalone Prepared path a class's public fields are defined: an instance field by the class's
// constructor unit (at its entry for a base class, before its parameters are bound, and where `super(…)` returns for a
// derived one; the implicit constructor of a class without a `constructor` is that unit), a static field where the
// class is evaluated, after every method, with the class as its initializer's `this`. A field is an own data property
// made by [[DefineOwnProperty]], so no inherited setter runs. An instance field's computed key, a private name, an
// auto-accessor, a `super` or direct `eval` in an initializer and a static block stay refused at select. Each compile
// takes seconds, so the sub-checks are batched.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;

it.each([
  [
    "instance fields of a class without a constructor: own data properties in order, `this` in an initializer",
    `class C { x = 1; y; 'z' = this.x + 1; 3 = "n"; f = () => this.x; g = function () {}; m() { return this.x; } }
var c = new C(), d = Object.getOwnPropertyDescriptor(c, "y");
var out = [c.x, String(c.y), c.z, c[3], c.f(), c.g.name, c.f.name, c.m(), Object.keys(c).join("."),
  d.writable && d.enumerable && d.configurable, "x" in C.prototype, new C().f === c.f].join();`,
  ],
  [
    "a base constructor defines its fields before it binds a parameter; a derived one where super() returns",
    `var log = [];
class B { constructor(a = log.push("param")) { log.push("body"); this.b = 1; } p = log.push("field"); }
class D extends B { q = this.b + 1; }
class E extends B { r = 7; constructor() { log.push("pre"); super(); log.push("post" + this.r); } }
class F extends E { s = this.r + 1; }
var d = new D(), e = new E(), f = new F();
var out = log.join() + "|" + [d.q, e.r, f.s, Object.keys(f).join(".")].join();`,
  ],
  [
    "a field is defined, not assigned: no inherited setter runs, and a frozen object refuses it",
    `var r = [];
class S { set x(v) { r.push("setter"); } }
class T extends S { x = 3; }
r.push(new T().x, Object.prototype.hasOwnProperty.call(new T(), "x"));
class P { constructor() { return Object.freeze({}); } }
class Q extends P { z = 1; }
try { new Q(); } catch (e) { r.push(e.constructor.name); }
var out = r.join();`,
  ],
  [
    "static fields: defined after the methods, in order, with the class as `this` and its binding initialized",
    `var k = "kk", log = "";
class C {
  static [(log += "1", k)] = (log += "3", 1);
  static [(log += "2", "m")]() {}
  static self = C; static n = C.kk + this.kk; static [k + "f"] = function () {}; static a = () => this; static u;
}
var d = Object.getOwnPropertyDescriptor(C, "u");
var out = [log, C.kk, C.self === C, C.n, C.kkf.name, C.a() === C, Object.keys(C).join("."),
  d.writable && d.enumerable && d.configurable, "u" in C && C.u === undefined].join();`,
  ],
  [
    "new.target in an initializer is undefined; a class expression's fields; a static field named as a function's own",
    `var D = class { static x = new.target; y = new.target; constructor() { this.nt = new.target; } };
var d = new D();
class N { static name = "own"; static length = 7; }
var out = [String(D.x), String(d.y), d.nt === D, N.name, N.length].join();`,
  ],
])("%s", async (_label, body) => agreesWithNode(body, true, runnerOptions()), SLOW);

it.each([
  ["an instance field's computed key", "var k = 'x';\nclass C { [k] = 1; }\nnew C();", "evaluates a computed key"],
  ["a private field", "class C { #x = 1; }\nnew C();", "has a private name"],
  ["an auto-accessor", "class C { accessor x = 1; }\nnew C();", "has an auto-accessor"],
  [
    "a super property in an initializer",
    "class B { m() {} }\nclass C extends B { x = super.m(); }\nnew C();",
    "has a `super` reference in a field initializer",
  ],
  ["a direct eval in an initializer", "class C { x = eval('1'); }\nnew C();", "eval"],
  [
    "a field's computed key that makes a function",
    "class C { static [(() => 'x')()] = 1; }",
    "has a computed key that makes a function",
  ],
  [
    "instance fields of a derived class whose constructor calls super() at two sites",
    "class B {}\nclass C extends B { x = 1; constructor(a) { if (a) super(); else super(); } }\nnew C();",
    "has an instance field of a derived class whose constructor has more than one `super(…)` call",
  ],
  ["a static block", "class C { static x = 1; static { C.x = 2; } }", "static block"],
])(
  "refuses %s at select",
  async (_label, source, detail) => expect(await refusal(source, runnerOptions())).toContain(detail),
  SLOW,
);
