// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8167 — on the standalone Prepared path a class's `extends` clause is evaluated at its definition (heritage first,
// its IsConstructor and `prototype` checks, `extends null`), its `prototype` inherits the heritage's, and a derived
// constructor runs `super(…)` (the parent's [[Construct]] of the new object, its `this` bound once, a ReferenceError
// before and after), its implicit `constructor(...args) { super(...args); }` included, and completes as §10.2.2 says.
// The derived constructor's [[Prototype]] is its heritage, so its statics, `constructor` lookups and
// Object.getPrototypeOf agree with node; a function's chain walk for a function and an inherited `@@hasInstance` end
// at named run-time aborts. A realm built-in heritage other than `Object`, a constructor `super` property, a spread `super`
// argument and a program that reads `new.target` stay refused at select. Each compile takes seconds, so the sub-checks
// are batched.
import { afterEach, expect, it, vi } from "vitest";
import { compile } from "../src/index.js";
import { abortsAtRunTime, agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;

it.each([
  [
    "a derived class's instances inherit the heritage's prototype; the implicit constructor passes every argument",
    `var log = "";
class B { constructor(x, y, w) { this.x = x; this.y = y; log += typeof w; } m() { return this.x + 1; } }
class D extends B {}
class E extends D {}
var d = new D(4), e = new E(1, 2, 3), z = new E();
var out = log + "|" + d.x + d.m() + e.y + typeof z.x + "|" + (d instanceof D) + (d instanceof B) + (e instanceof D) +
  (Object.getPrototypeOf(D.prototype) === B.prototype) + (Object.getPrototypeOf(e) === E.prototype) +
  Object.getOwnPropertyNames(D.prototype).join();
try { D(); } catch (err) { out += "|" + err.constructor.name; }`,
  ],
  [
    "super(…) binds this once: a ReferenceError before it and on a second call; an object result replaces it",
    `var log = [], o = {}, r = [];
function P(a, b) { log.push(a, b, typeof this); this.p = 1; }
class D extends P {
  constructor() {
    try { this.q; } catch (e) { r.push(e.constructor.name); }
    const v = super(1, 2);
    r.push(v === this);
    try { super(); } catch (e) { r.push(e.constructor.name); }
    this.q = 2;
  }
}
function R() { return o; }
class F extends R { constructor() { super(); r.push(this === o); } }
class G extends F {}
var d = new D();
var out = log.join() + "|" + r.join() + "|" + d.p + d.q + (new F() === o) + (new G() === o);`,
  ],
  [
    "a derived constructor's completion: an object, undefined (this), any other value a TypeError",
    `var o = {}, r = [];
function P() {}
class A extends P { constructor() { super(); return o; } }
class U extends P { constructor() { super(); return undefined; } }
class S extends P { constructor() { super(); return 1; } }
class Q extends P { constructor() {} }
class O extends P { constructor() { return o; } }
r.push(new A() === o, new U() instanceof U, new O() === o);
try { new S(); } catch (e) { r.push(e.constructor.name); }
try { new Q(); } catch (e) { r.push(e.constructor.name); }
var out = r.join();`,
  ],
  [
    "extends null, extends Object, and the heritage checks",
    `var r = [], o = {};
class N extends null {}
class M extends null { constructor() { return o; } }
class T extends null { constructor() { this.x = 1; } }
try { new N(); } catch (e) { r.push(e.constructor.name); }
try { new T(); } catch (e) { r.push(e.constructor.name); }
r.push(new M() === o, Object.getPrototypeOf(N.prototype) === null);
class K extends Object { constructor(a) { super(a); this.k = 1; } }
class L extends K {}
var l = new L(7);
r.push(l.k, l instanceof K, l instanceof Object, Object.getPrototypeOf(K.prototype) === Object.prototype);
var out = r.join();`,
  ],
  [
    "the heritage is evaluated before the class's keys and checked: IsConstructor, then its prototype",
    `var log = "", r = [];
function g() {}
g.prototype = 1;
var gen = function* () {};
function P() {}
function h() { log += "h"; return P; }
try { (class extends 3 {}); } catch (e) { r.push(e.constructor.name); }
try { (class extends g {}); } catch (e) { r.push(e.constructor.name); }
try { (class extends gen {}); } catch (e) { r.push(e.constructor.name); }
try { (class extends undefined {}); } catch (e) { r.push(e.constructor.name); }
var D = class extends h() { [(log += "k", "m")]() {} };
var out = r.join() + log + typeof D.prototype.m;`,
  ],
  [
    "the constructor's [[Prototype]] is its heritage: inherited statics through constructor and class reads",
    `var r = [];
class B { constructor() { r.push(String(this.constructor.tag)); } who() { return this.constructor.tag; } }
B.tag = "T";
class D extends B { m() { return String(this.constructor.tag); } }
var d = new D();
r.push(d.m(), String(d.who()), String(Object.getOwnPropertyDescriptor(D.prototype, "constructor").value.tag));
r.push(String(d.constructor.hasOwnProperty("tag")), typeof d.constructor.hasOwnProperty, d.constructor === D);
r.push(Object.getPrototypeOf(d.constructor) === B, Object.getPrototypeOf(D) === Function.prototype);
r.push(D.prototype.constructor.tag, Object.getPrototypeOf(new D()).constructor.tag);
r.push(String(D.prototype === B.prototype));
var out = r.join();`,
  ],
  [
    "static members, accessors and data inherited along a chain of derived classes",
    `var r = [], log = "";
class B { static s() { return 1; } static set x(v) { log += "set" + v; } static get y() { return "gy"; } }
B.e = 1;
Object.defineProperty(B, "tag", { get: function () { return "G"; } });
B.call = function () { return "shadowed"; };
class D extends B { static own() { return this.y; } }
D.x = 5;
var k = "tag";
r.push(log, Object.prototype.hasOwnProperty.call(D, "x"), D.own(), D.y, typeof D.s, D[k], D.call === B.call);
for (var key in D) r.push("k" + key);
r.push(Object.getOwnPropertyNames(D).join("|"), "tag" in D, Reflect.has(D, "e"));
class E extends D {}
r.push(E.own(), E.e, Object.getPrototypeOf(E) === D, E.name, E.length);
D.e = 2;
r.push(B.e, E.e);
var out = r.join();`,
  ],
  [
    "a function heritage's statics, and extends Object",
    `var r = [];
function P() { this.p = 1; }
P.st = "pst";
class D extends P {}
r.push(D.st, Object.getPrototypeOf(D) === P, new D().p, D.call === Function.prototype.call);
class O extends Object { constructor() { super(); this.a = 1; } }
r.push(new O().a, Object.getPrototypeOf(O) === Object, new O() instanceof Object, typeof O.keys);
var out = r.join();`,
  ],
])("%s", async (_label, body) => agreesWithNode(body, true, runnerOptions()), SLOW);

it.each([
  [
    "a function's chain walk for a function (B.isPrototypeOf(D))",
    "class B {}\nclass D extends B {}\nB.isPrototypeOf(D);",
    "a function's [[Prototype]] walk through a class heritage",
  ],
  [
    "an inherited @@hasInstance",
    "class B { static [Symbol.hasInstance](v) { return v === 1; } }\nclass D extends B {}\n1 instanceof D;",
    "an object's @@hasInstance, which the realm does not honour",
  ],
])(
  "ends %s at a named run-time abort",
  async (_label, source, reason) => {
    await abortsAtRunTime(source, runnerOptions(), reason);
  },
  SLOW,
);

it.each([
  ["a realm built-in heritage", "class A extends Array {}\nnew A();", "extends the realm global `Array`"],
  [
    "a constructor super property",
    "class B { m() {} }\nclass C extends B { constructor() { super(); super.m(); } }\nnew C();",
    "a `super` reference",
  ],
  [
    "a derived class in a program that reads new.target",
    "class B { constructor() { this.t = new.target; } }\nclass C extends B {}\nnew C();",
    "reads `new.target`, which `super(…)` does not pass on yet",
  ],
  [
    "a closure over a derived constructor's this",
    "class B {}\nclass C extends B { constructor() { super(); (() => this)(); } }\nnew C();",
    "a closure over a derived constructor's `this`",
  ],
  [
    "a spread argument of super",
    "class B {}\nclass C extends B { constructor() { super(...[1]); } }\nnew C();",
    "a spread argument in `super(…)`",
  ],
])(
  "refuses %s at select",
  async (_label, source, detail) => expect(await refusal(source, runnerOptions())).toContain(detail),
  SLOW,
);

// The ordinary pipeline's derived constructor keeps its legacy `_init` ABI: its unit takes no derived frame, so it
// still emits through the IR (the merge queue's hybrid floor; website/playground/examples/js/classes.ts).
it(
  "keeps the ordinary pipeline's derived constructor on the IR",
  async () => {
    const source = `class A { #n: string; constructor(n: string) { this.#n = n; } speak(): string { return this.#n; } }
class D extends A { #b: string; constructor(n: string, b: string) { super(n); this.#b = b; }
  speak(): string { return super.speak() + this.#b; } }
export function test(): number { return new D("a", "b").speak().length; }`;
    const result = await compile(source, { target: "standalone", trackIrOutcomes: true });
    expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
    const { instance } = await WebAssembly.instantiate(result.binary, {});
    expect((instance.exports as { test(): number }).test()).toBe(2);
    for (const unit of ["D_new", "D_speak"])
      expect(
        result.irOutcomes?.find((outcome) => outcome.displayName === unit),
        unit,
      ).toMatchObject({
        kind: "emitted",
      });
  },
  SLOW,
);
