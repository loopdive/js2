// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9189 — Object.setPrototypeOf of a class: `super(…)` constructs, and `super.x` reads, the [[Prototype]] the class has
// at that moment; `bind` gives a bound function any prototype its target may have. The answers agree with node.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const OUTCOME = `function outcome(f) { try { return String(f()); } catch (e) { return e.name; } }
var set = Object.setPrototypeOf, get = Object.getPrototypeOf, out = [];
function check(f) { out.push(outcome(f)); }`;

it.each([
  [
    "super(…) constructs the new parent",
    `${OUTCOME}
class A { constructor(v) { this.from = "A" + v; } static who() { return "A"; } }
class B { constructor(v) { this.from = "B" + v; } static who() { return "B"; } }
class Implicit extends A { field = 1; }
class Explicit extends A { constructor(v) { const run = () => super(v); run(); this.own = 2; } static who() { return super.who(); } }
function seen(C) { var o = new C(7); return [o.from, o instanceof A, o instanceof B, o instanceof C, C.who()]; }
check(function () { return seen(Implicit); });
check(function () { return seen(Explicit); });
check(function () { set(Implicit, B); set(Explicit, B); return get(Explicit) === B; });
check(function () { return seen(Implicit).concat(new Implicit(1).field); });
check(function () { return seen(Explicit).concat(new Explicit(1).own); });
check(function () { set(Explicit, A); return seen(Explicit); });
class Leaf extends Implicit {}
check(function () { return seen(Leaf); });
out = out.join("|");`,
  ],
  [
    "a new parent that cannot construct is a TypeError after the arguments",
    `${OUTCOME}
var log = [];
class C extends Object { constructor() { super(log.push("argument")); } }
class D extends Object {}
var parents = [parseInt, () => 1, null, {}, Function.prototype, { get prototype() { log.push("prototype"); } }];
for (var i = 0; i < parents.length; i++) {
  set(C, parents[i]); set(D, parents[i]);
  check(function () { return new C(); });
  check(function () { return new D(); });
}
out.push(log.length);
out = out.join("|");`,
  ],
  [
    "a class that extends null, a base class and a cycle",
    `${OUTCOME}
class A { constructor() { this.from = "A"; } }
class N extends null {}
class Base { static read() { return super.x; } static remove() { delete super.x; } }
class Derived extends Base {}
check(function () { return new N(); });
check(function () { set(N, A); var n = new N(); return [n.from, n instanceof N, get(N.prototype)]; });
check(function () { set(Base, { x: 5 }); return [Base.read(), Derived.read(), new Base() instanceof Base, typeof Base.call]; });
check(function () { set(Base, null); return Base.read(); });
check(function () { return Base.remove(); });
check(function () { return set(Base, Derived); });
check(function () { return Reflect.setPrototypeOf(Base, Derived); });
out = out.join("|");`,
  ],
  [
    "bind of a function with an object or null as its prototype",
    `${OUTCOME}
function f() { return this; }
var parent = { length: 42, inherited: 1 };
check(function () { set(f, parent); delete f.length;
  var bound = Function.prototype.bind.call(f, 3, 1); return [bound.length, bound.inherited, get(bound) === parent, typeof bound.call]; });
check(function () { set(f, null); var bound = Function.prototype.bind.call(f, 3); return [get(bound), bound() == 3]; });
out = out.join("|");`,
  ],
])(
  "agrees with node: %s",
  async (_name, source) => {
    await agreesWithNode(source, true, runnerOptions());
  },
  SLOW,
);

it(
  "reads the parent before the arguments (§13.3.7.1 steps 3 and 4), where V8 reads it after them",
  async () => {
    const source = `${OUTCOME}
class A { constructor() { this.from = "A"; } }
class B { constructor() { this.from = "B"; } }
class During extends A { constructor() { super(set(During, B)); } }
class Before extends A { constructor() { set(Before, B); super(); } }
check(function () { return [new During().from, new During().from, new Before().from]; });
out = out.join("|");`;
    await agreesWithNode(source, true, runnerOptions(), () => "A,B,B");
  },
  SLOW,
);
