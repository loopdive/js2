// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8947 — super property references in class members on the standalone Prepared path. A member's [[HomeObject]] (the
// prototype, or the class for a static member) is kept in its class's record; the base is its [[GetPrototypeOf]] at
// each access, and `this` is the receiver. Each compile takes seconds, so the sub-checks are batched.
import { expect, it } from "vitest";
import { agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 240_000;

it.each([
  [
    // §13.3.7.1, §10.2.7 MakeMethod: methods, accessors and the constructor read the prototype's [[Prototype]].
    "reads, calls and writes in methods, accessors, static members and constructors",
    `var log = [];
class A {
  m(x) { return "A.m" + x + (this === o); }
  get g() { return "A.g" + (this === o); }
  set s(v) { log.push("A.s" + v + (this === o)); }
  static sm() { return "A.sm:" + this.name; }
}
A.prototype.v = "pv";
class B extends A {
  constructor() { super(); this.c = super.m(0); }
  m(x) { return "B>" + super.m(x); }
  get g() { return "B>" + super.g; }
  set s(v) { super.s = v; }
  w() { super.own = 4; return Object.prototype.hasOwnProperty.call(this, "own") + ":" + this.own; }
  k(name) { return super[name]; }
  static sm() { return "B>" + super.sm(); }
}
var o = new B();
log.push(o.m(1), o.g, o.k("v"), o.k("missing"), o.w(), B.sm(), o.c);
o.s = 2;
var out = log.join();`,
  ],
  [
    // §13.3.7.3 GetSuperBase: [[HomeObject]].[[GetPrototypeOf]]() at each access, so a borrowed method keeps its home.
    "the base is looked up at the access; a borrowed method keeps its home and takes its receiver",
    `class A { who() { return "A"; } }
class X { who() { return "X"; } }
class B extends A { who() { return super.who(); } recv() { return super.self; } }
A.prototype.self = 1;
Object.defineProperty(A.prototype, "self", { get() { return this.tag; } });
var b = new B(), r = [b.who()];
Object.setPrototypeOf(B.prototype, X.prototype);
r.push(b.who());
var other = { tag: "other", who: B.prototype.who, recv: B.prototype.recv };
r.push(other.who(), other.recv());
var out = r.join();`,
  ],
  [
    // §13.3.7.1: GetThisBinding, then the key expression, then the base; ToPropertyKey when the reference is consumed.
    "order: this, the key, the base, the right-hand side, then ToPropertyKey; a null base is a TypeError",
    `var log = [];
function t(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }
var key = { toString() { log.push("key"); return "p"; } };
class N extends null { get(k) { return super[(log.push("expr"), k)]; } put(k) { super[(log.push("lhs"), k)] = (log.push("rhs"), 1); } }
// A null base: V8 converts the key before GetValue's and PutValue's ToObject, which the spec orders first.
log.push(t(() => N.prototype.get("p")), t(() => N.prototype.put("p")));
class P { m() { return super[key]; } put() { super[(log.push("lhs"), key)] = (log.push("rhs"), 2); return this.p; } }
Object.setPrototypeOf(P.prototype, { p: "found" });
log.push(new P().m(), new P().put());
var out = log.join();`,
  ],
  [
    // §9.1.1.3.4: a ReferenceError before \`super(…)\`, also as the key of a super reference.
    "a derived constructor: super properties before super() are a ReferenceError, after it they read the prototype",
    `function t(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }
class A { m() { return "m"; } }
class B extends A { constructor() { super.m(); super(); } }
class C extends A { constructor() { super[super()]; } }
class D extends A { constructor() { super(); this.v = super.m() + super["m"](); } }
var out = [t(() => new B()), t(() => new C()), new D().v].join();`,
  ],
  [
    "arrows inherit the home and the receiver, also nested and in a nested class's members",
    `class A { m() { return "A" + this.n; } static s() { return "S" + this.name; } }
class B extends A {
  constructor() { super(); this.n = 1; }
  viaArrow() { return (() => (() => super.m())())(); }
  static viaArrow() { return (() => super.s())(); }
}
function make(n) {
  return class extends A { constructor() { super(); this.n = n; } m() { return "inner>" + super.m(); } f() { return [1].map(() => super.m()).join(); } };
}
var C = make(5), D = make(6);
var out = [new B().viaArrow(), B.viaArrow(), new C().m(), new D().f(), new C().f()].join();`,
  ],
  [
    // §13.5.1.2 step 5.a: \`delete\` of a super reference is a ReferenceError, after its operands are evaluated.
    "delete super.x and super[k] throw a ReferenceError; strict assignment to a non-writable property is a TypeError",
    `var log = [];
function t(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }
class A {}
Object.defineProperty(A.prototype, "ro", { value: 1, writable: false });
class B extends A { d() { return delete super.x; } e() { return delete super[(log.push("k"), "x")]; } f() { super.ro = 2; } }
var b = new B();
log.push(t(() => b.d()), t(() => b.e()), t(() => b.f()), "x" in A.prototype);
var out = log.join();`,
  ],
  [
    "super in methods of object literals keeps working beside classes, and delete of one throws",
    `var base = { m() { return "base" + this.k; } };
var o = { __proto__: base, k: 1, m() { return "o>" + super.m(); }, a() { return (() => super.m())(); }, d() { delete super.k; } };
function t(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }
class C { m() { return [o.m(), o.a(), t(() => o.d()), o.k].join(); } }
var out = new C().m();`,
  ],
])("%s", async (_label, body) => agreesWithNode(body, true, runnerOptions()), SLOW);

it.each([
  ["an update of a super property", `class A { m() { super.x += 1; } } new A().m();`],
  ["a spread call through super", `class A { m() { return super.toString(...[]); } } new A().m();`],
  [
    "an arrow over a derived constructor's super",
    `class B extends Object { constructor() { super(); (() => super.x)(); } } new B();`,
  ],
])(
  "refuses %s by name",
  async (_label, source) =>
    expect(await refusal(source, runnerOptions())).toContain(
      "a `super` reference other than a derived constructor's own `super(…)` call (#8167)",
    ),
  SLOW,
);
