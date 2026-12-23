// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8470, #8471 — `super(…)` on the standalone Prepared path is Construct(parent, arguments, new.target): a bound parent
// is constructed as its target, which also replaces a new.target that is that parent, and each `super(…)` makes an
// object of its own.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 240_000;

it.each([
  [
    "a bound parent constructs its target, with the bound arguments first",
    `var r = [], t = {};
function Q(a, b) { this.s = a + "/" + b; this.own = this !== t; }
var X = Q.bind(t, "b");
X.prototype = { inherited: 1 };
class B extends X { constructor(a) { super(a); } }
var b = new B("c");
r.push(b.s, b.own, Object.keys(t).length, b.inherited, b instanceof B, b instanceof Q);
class K { constructor(a, b, c) { this.all = [a, b, c].join("-"); } }
var Y = K.bind(null, 1).bind(null, 2);
Y.prototype = K.prototype;
class C extends Y {}
r.push(new C(3).all, new C(3) instanceof K);
var out = r.join();`,
  ],
  [
    "a newTarget that is the bound parent becomes its target",
    `var r = [];
function on(o, p) { r.push(Object.getPrototypeOf(o) === p); return o; }
function Q(a) { this.a = a; }
var P = Q.bind(null, 7), PP = P.bind(null);
P.prototype = { x: 1 };
PP.prototype = { y: 1 };
class B extends P {}
class E extends B { constructor() { super(); this.e = 1; } }
class C extends PP { constructor() { super(); } }
r.push(on(Reflect.construct(B, [], P), Q.prototype).a, on(Reflect.construct(E, [], P), Q.prototype).e);
on(Reflect.construct(C, [], PP), Q.prototype);
on(Reflect.construct(C, [], P), Q.prototype);
on(Reflect.construct(B, [], PP), PP.prototype);
on(Reflect.construct(B, [], Q), Q.prototype);
on(Reflect.construct(B, [], E), E.prototype);
on(new B(), B.prototype);
function S() {}
S.prototype = 5;
var T = S.bind(null);
T.prototype = { x: 1 };
class G extends T {}
on(Reflect.construct(G, [], T), Object.prototype);
class L extends Array {}
var M = Array.bind(null, 1, 2);
M.prototype = { z: 1 };
class N extends M {}
r.push(on(Reflect.construct(N, [3], M), Array.prototype).length, new N(3).z);
var out = r.join();`,
  ],
  [
    "a derived class in a block, whose constructor is a closure, passes the newTarget on (#8329)",
    `var r = [];
function Q(a) { this.a = a; }
var P = Q.bind(null, 7);
P.prototype = { x: 1 };
{
  const k = 5;
  class B extends P { constructor(a) { super(a); this.k = k; } }
  class E extends B {}
  for (const [C, target] of [[B, P], [E, P], [E, E]]) {
    const o = Reflect.construct(C, [1], target);
    r.push(Object.getPrototypeOf(o) === (target === P ? Q : target).prototype, o.a, o.k, o.x);
  }
}
var out = r.join();`,
  ],
  [
    "each super(…) makes its own object",
    `var r = [], seen = [];
class A { constructor(a) { seen.push(this); this["k" + a] = a; if (a === 1) throw 0; } }
class B extends A { constructor() { try { super(1); } catch (e) {} super(2); } }
var b = new B();
r.push(Object.keys(b).join("-"), seen.length, seen[0] === seen[1], seen[1] === b, seen[0] instanceof B);
class C extends A { constructor() { super(3); try { super(5); } catch (e) { r.push(e instanceof ReferenceError); } } }
r.push(Object.keys(new C()).join("-"));
class O extends Object { constructor() { super(); this.first = 1; try { super(); } catch (e) {} } }
r.push(new O().first, new O() instanceof O);
class L extends Array { constructor() { super(1, 2); this.kept = 1; try { super(3); } catch (e) {} } }
r.push(new L().length, new L().kept, new L() instanceof L);
var out = r.join();`,
  ],
  [
    "a parent that answers another object, and one with a prototype of its own",
    `var r = [], other = { other: 1 };
function P(a) { this.a = a; if (a > 1) return other; }
P.prototype.m = function () { return this.a; };
class D extends P { constructor(a) { super(a); this.d = a; } }
class E extends D {}
r.push(new D(1).m(), new D(2) === other, other.d, new E(1).m(), Object.getPrototypeOf(new E(1)) === E.prototype);
var out = r.join();`,
  ],
])("%s", (_name, source) => agreesWithNode(source, true, runnerOptions()), SLOW);
