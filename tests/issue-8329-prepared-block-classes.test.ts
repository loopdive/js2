// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8329 — on the standalone Prepared path a class in a block or a function is a class value: its members are closures
// of the code that evaluates the definition, so they read and write the bindings around the class, and each
// evaluation of the definition makes a class of its own. The class's name is a binding its members capture
// (§15.7.14 steps 2–4), a class expression's inner name included. A top-level class declaration keeps member units.
// Spread arguments (`super(...args)`, `new C(...args)`) stay refused: #8337. Each compile takes seconds, so the
// sub-checks are batched.
import { expect, it } from "vitest";
import { agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 240_000;

it.each([
  [
    "the test262 harness shape: a subclass of a constructor in a parameter that counts its constructor's calls",
    `var r = [];
function checkSubclassConstructorNotCalled(construct, a, b, method, arg) {
  let called = 0;
  class MySubclass extends construct {
    constructor() { ++called; super(a, b); }
  }
  const instance = new MySubclass();
  r.push(called);
  MySubclass.prototype.constructor = undefined;
  const result = instance[method](arg);
  r.push(called, Object.getPrototypeOf(result) === construct.prototype, result.x, instance instanceof MySubclass);
}
class Point { constructor(x, y) { this.x = x; this.y = y; } add(n) { return new Point(this.x + n, this.y); } }
checkSubclassConstructorNotCalled(Point, 1, 2, "add", 5);
var TH = { check(construct, a) { let called = 0; class MySubclass extends construct { constructor() { ++called; super(a); } }
  new MySubclass(); new MySubclass(); return called; } };
r.push(TH.check(Point, 3));
var out = r.join();`,
  ],
  [
    "instance, static, accessor and computed members over captured bindings the enclosing function shares",
    `var r = [];
function make(P, tag) {
  let calls = 0, log = "";
  class S extends P {
    constructor(a, b) { calls++; super(a, b); this.t = tag; }
    m() { log += "m"; return calls; }
    get g() { return tag + calls; }
    set g(v) { calls = v; }
    static s() { return tag + "!" + calls; }
    static get count() { return calls; }
    ["k" + tag]() { return 1; }
  }
  return { S, calls: function () { return calls; }, log: function () { return log; }, bump: function () { calls += 10; } };
}
function B(x, y) { this.x = x; this.y = y; }
var p = make(B, "p"), q = make(B, "q");
var a = new p.S(1, 2), b = new p.S(3, 4), c = new q.S(5, 6);
r.push(a.x, b.y, c.t, a.m(), c.m(), p.log(), p.S.s(), q.S.s(), a.g, p.S.count);
a.g = 7; r.push(p.calls(), b.g, c.g); p.bump(); r.push(a.m(), p.S.count, q.S.count);
r.push(p.S === q.S, p.S.prototype === q.S.prototype, a instanceof p.S, a instanceof q.S, a instanceof B, typeof a.kp, typeof c.kq, typeof a.kq);
r.push(p.S.name, p.S.length, Object.getOwnPropertyNames(p.S.prototype).join("/"));
try { p.S(1, 2); } catch (e) { r.push(e.constructor.name); }
var out = r.join();`,
  ],
  [
    "one class per evaluation of a block; a class in a block, an object method, a function expression, a class member, an arrow",
    `var r = [], cs = [];
function loop() {
  for (var i = 0; i < 3; i++) {
    let n = i * 10;
    class C { v() { return n++; } static id() { return n; } }
    cs.push(C);
  }
}
loop();
r.push(cs[0] === cs[1], cs[0].prototype === cs[1].prototype, new cs[0]().v(), new cs[0]().v(), new cs[2]().v(), cs[1].id(), cs[0].id());
{
  let k = 5;
  class T { constructor() { this.k = k; } who() { return T.name + (this instanceof T) + (this.constructor === T); } }
  r.push(new T().k, k, new T().who());
  var keep = function () { return new T().k; };
}
r.push(keep());
var E = class Inner { self() { return Inner; } static n() { return typeof Inner + Inner.name; } };
r.push(new E().self() === E, E.n());
var o = { m() { class Q { constructor(v) { this.v = v; } dbl() { return this.v * 2; } } return new Q(21).dbl(); } };
r.push(o.m());
var f = function (x) { class Z { get x() { return x; } } return new Z(); };
r.push(f(4).x, f(5).x);
class Outer { make(y) { class In { y() { return y; } } return new In(); } static mk(y) { return class { y() { return y + 1; } }; } }
r.push(new Outer().make(8).y(), new (Outer.mk(8))().y());
var arrow = (z) => class { z() { return z; } };
r.push(new (arrow(3))().z());
var out = r.join();`,
  ],
  [
    "new.target, [[Call]], an object result, parameter defaults, a generator method and the class's name in a nested class",
    `var r = [];
function f() {
  class Base { constructor() { this.nt = new.target === Base; this.n = new.target.name; } }
  var b = new Base();
  try { Base(); } catch (e) { r.push(e.constructor.name); }
  return b.nt + b.n;
}
r.push(f());
function g() {
  var o = {};
  class A { constructor(v) { this.v = v; return o; } }
  class D { constructor(a = 3, { b } = { b: 4 }) { this.s = a + b; } }
  class G { *gen() { yield 1; yield 2; } }
  var it = new G().gen(), n = it.next().value + it.next().value;
  return (new A(1) === o) + "" + new D().s + new D(1, { b: 1 }).s + n;
}
r.push(g());
function t() { var seen = []; class W { constructor() { seen.push(typeof W); } } new W(); return seen.join() ; }
r.push(t());
var out = r.join();`,
  ],
  [
    "nested derived classes: the implicit constructor, extends null, the completion rules and the constructor's [[Prototype]]",
    `var r = [];
function h(P) {
  class X extends P {}
  class Y extends X { constructor(a) { super(a + 1); this.z = this.p + 1; } }
  class N extends null { static s() { return 1; } }
  var y = new Y(1), o = {};
  class R extends P { constructor() { super(0); return o; } }
  class U extends P { constructor() { } }
  try { new U(); r.push("no"); } catch (e) { r.push(e.constructor.name); }
  r.push(y.p, y.z, y instanceof P, N.s(), Object.getPrototypeOf(X) === P, new R() === o, typeof y.pm);
}
function P0(p) { this.p = p; }
P0.prototype.pm = function () {};
h(P0);
var out = r.join();`,
  ],
  [
    "a heritage that is a function's first value (a parameter) links the prototype and the constructor",
    `var r = [];
function P0(p) { this.p = p; }
class X extends P0 {}
r.push(Object.getPrototypeOf(X) === P0);
function h(P) { class Z extends P {} r.push(Object.getPrototypeOf(Z) === P); var W = class extends P { constructor() { super(); } }; r.push(Object.getPrototypeOf(W) === P); }
h(P0);
h(X);
var out = r.join();`,
  ],
  [
    "this in members and their arrows, a static factory, and classes in switch, catch, for-of and if blocks",
    `var r = [];
function f(v) {
  var late = 5;
  class C {
    constructor() { this.v = v; this.fs = [() => this.v, () => late]; }
    static make() { return new this(); }
    get twice() { return this.v * 2; }
    arrow() { var self = this; return [1, 2].map((x) => x + this.v + (self === this ? 0 : 100)).join("+"); }
  }
  var c = C.make();
  late = 6;
  r.push(c.v, c.fs[0](), c.fs[1](), c.twice, c.arrow(), c instanceof C);
  switch (v) { case 3: class K { k() { return v * 3; } } r.push(new K().k()); }
  try { throw new C(); } catch (e) { var caught = e; class T { t() { return caught.v + 1; } } r.push(new T().t()); }
  for (var x of [7, 8]) { class L { l() { return x; } } r.push(new L().l()); }
  if (v) { class I { static get i() { return "i" + v; } } r.push(I.i); }
}
f(3);
var out = r.join();`,
  ],
  [
    "a class statement that ends a function body, and its definition's abrupt completions",
    `var r = [];
function f(x) { r.push("f"); class C extends x {} }
function t(fn) { try { fn(); return "none"; } catch (e) { return e instanceof TypeError ? "TypeError" : "other"; } }
r.push(t(function () { class C extends 1 {} }));
r.push(t(function () { var k = { toString() { throw new TypeError("k"); } }; class C { [k]() {} } }));
r.push(t(() => { class C { static get [r.push("key")]() { return 1; } } }));
r.push(f(Object));
var h = function () { if (r.length) { class D { m() { return 7; } } r.push(new D().m()); } };
h();
var out = r.join();`,
  ],
])("%s", async (_label, body) => agreesWithNode(body, true, runnerOptions()), SLOW);

it.each([
  [
    "a read before a nested class declaration",
    "function f() { var c = C; class C {} return c; }\nf();",
    "is read before its definition may have run",
  ],
  [
    "a read of a nested class from a hoisted function",
    "function f() { function g() { return C; } class C {} return g(); }\nf();",
    "is read before its definition may have run",
  ],
  [
    "a read of a class expression's name in its heritage",
    "var f = function () { return class C extends (C, Object) {}; };\nf();",
    "is read before its definition may have run",
  ],
  [
    "a write of a nested class's binding",
    "function f() { class C {} C = 1; }\nf();",
    "has a binding the program writes",
  ],
  [
    "a spread argument of super in a nested class",
    "function f(P, args) { class C extends P { constructor() { super(...args); } } return new C(); }\nf(Object, []);",
    "a spread argument in `super(…)`",
  ],
  [
    "a static block in a nested class",
    "function f() { class C { static {} } return new C(); }\nf();",
    "a static block",
  ],
  ["a static block in a nested class nothing reads", "function f() { class C { static {} } }\nf();", "a static block"],
])(
  "refuses %s at select",
  async (_label, source, detail) => expect(await refusal(source, runnerOptions())).toContain(detail),
  SLOW,
);
