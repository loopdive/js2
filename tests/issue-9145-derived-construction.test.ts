// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9145: `new` of a class with `extends` makes one object and passes it to the parent constructors, and the instances
// are compact records. The constructor of a class that leads with `super(…)` keeps `this` in a local. Each row is checked
// against node.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;

const SHAPES = `"use strict";
var out = "";
function put(v) { out += String(v) + ";"; }
function show(o) { put(Object.keys(o).map((k) => k + "=" + String(o[k])).join()); }
function fails(f) { try { f(); put("no error"); } catch (e) { put(e.name); } }
class Shape { constructor(n) { this.n = n; } area() { return this.n; } }
class Square extends Shape { constructor(n, s) { super(n); this.s = s; } area() { return this.s * this.s + super.area(); } }
class Cube extends Square { constructor(s) { super(1, s); this.volume = s * s * s; } }
class Same extends Square {}
class Four { p = 1; q = 2; r = 3; constructor(a, b, c, d) { sum = a + b + c + d; } }
var sum; for (var i = 0; i < 6; i++) { show(new Four(i, 1, 2, 3)); put(sum); var all = [new Shape(i), new Square(i, 2), new Cube(i), new Same(i, 3)];
  for (var o of all) { show(o); put(o.area()); put(o.constructor.name); put(o instanceof Square); } }
`;

const ROWS: readonly (readonly [string, string])[] = [
  ["three levels, and a class without a constructor", `put(new Cube(3).area());`],
  [
    "a parent that answers another object, a function or a primitive",
    `var other = { x: 1 }, fn = function () {};
class Gives { constructor(v) { this.own = 1; return v; } }
class Takes extends Gives { constructor(v) { super(v); this.y = 2; } }
for (var v of [other, fn, undefined]) { var t = new Takes(v); show(t); put(t === v); put(t instanceof Takes); }
class Plain { constructor(v) { this.own = 1; return v; } } show(new Plain(other));
function Old(v) { this.own = 1; return v; } class FromOld extends Old { constructor(v) { super(v); this.y = 3; } }
for (var v of [{ z: 1 }, 7, null, "text"]) { var t = new FromOld(v); show(t); put(t instanceof FromOld); }`,
  ],
  [
    "a derived constructor that returns",
    `class Returns extends Shape { constructor(v) { super(1); this.y = 2; return v; } }
for (var v of [{ z: 1 }, undefined]) show(new Returns(v));
fails(() => new Returns(7)); fails(() => new Returns(null));
class Early extends Shape { constructor(v) { super(1); if (v) return; this.late = v; } } show(new Early(1)); show(new Early(0));
class NoSuper extends Shape { constructor() { return { made: 1 }; } } show(new NoSuper());`,
  ],
  [
    "this before super, no super, and super twice",
    `fails(() => new (class extends Shape { constructor() { this.x = 1; super(1); } })());
fails(() => new (class extends Shape { constructor() { super(this); } })());
fails(() => new (class extends Shape { constructor() {} })());
var seen = [];
class Counts { constructor(n) { seen.push(this); this.n = n; } }
class Twice extends Counts { constructor() { super(1); try { super(2); } catch (e) { put(e.name); } this.end = 3; } }
show(new Twice()); put(seen.length); put(seen[0] === seen[1]); show(seen[1]);
class Never extends Shape { constructor() {} } fails(() => new Never()); class Loops extends Counts { constructor(k) { for (var i = 0; i < k; i++) super(i); } }
show(new Loops(1)); fails(() => new Loops(2)); fails(() => new Loops(0));`,
  ],
  [
    "super under a condition, in try, in an arrow and in eval",
    `class Either extends Shape { constructor(v) { if (v) super(1); else super(2); this.v = v; } } show(new Either(0)); show(new Either(1));
class Bad { constructor() { throw new RangeError("bad"); } }
class Tries extends Bad { constructor() { try { super(); } catch (e) { put(e.name); } this.x = 1; } } fails(() => new Tries());
class Arrow extends Shape { constructor() { const go = () => super(4); go(); this.x = 1; fails(go); } } show(new Arrow());
class After extends Shape { constructor() { const read = () => this.n; fails(read); super(5); put(read()); this.read = read; } } put(new After().read());
class Inner extends Shape { constructor() { super((() => 6)()); this.f = () => () => this; } } var inner = new Inner(); put(inner.f()() === inner);`,
  ],
  [
    "new.target and Reflect.construct",
    `class Knows { constructor() { this.name = new.target.name; } }
class Child extends Knows { constructor() { super(); this.mine = new.target.name; } }
show(new Knows()); show(new Child()); show(new (class Third extends Child {})());
var made = Reflect.construct(Child, [], Shape); show(made); put(made instanceof Child); put(made instanceof Shape);
fails(() => Child()); fails(() => Child.call({}));
function F() {} F.prototype = 3; put(Object.getPrototypeOf(Reflect.construct(Child, [], F)) === Object.prototype);`,
  ],
  [
    "spread, default and missing arguments, evaluated once and in order",
    `var log = (v) => (put("arg" + v), v);
class Many { constructor(a, b = log("b"), ...rest) { this.a = a; this.b = b; this.rest = rest; this.count = arguments.length; } }
class Passes extends Many { constructor(...args) { super(log(0), ...args, log(1)); } } class Direct extends Many { constructor() { super(log(0), log(1), log(2), log(3)); } }
class None extends Many { constructor() { super(); } }
show(new Passes()); show(new Passes(5, 6)); show(new Direct()); show(new None());`,
  ],
  [
    "a parent that is bound, null, no constructor or known only at run time",
    `fails(() => class extends Shape.bind(null, 9) {});
var bound = Shape.bind(null, 9); bound.prototype = { p: 1 }; class Bound extends bound { constructor() { super(8); this.z = this.p; } } show(new Bound());
class Nothing extends null { constructor() { super(); } } fails(() => new Nothing()); var three = 3, arrow = () => 1; fails(() => class extends three {}); fails(() => class extends arrow {});
for (var P of [Shape, Square, class extends Cube { constructor(n) { super(n); this.w = 1; } }]) show(new (class extends P { constructor(n) { super(n, 2); this.k = n; } })(3));`,
  ],
  [
    "built-in parents",
    `class Wrong extends Error { constructor(m) { super(m); this.code = 7; } } var w = new Wrong("text"); put(w.message); put(w.code); put(w instanceof Wrong); put(w instanceof Error); put(String(w));
class List extends Array { constructor() { super(); this.extra = 1; } } var l = new List(); l.push(4, 5); put(l.length); put(l.extra); put(Array.isArray(l)); put(l instanceof List);
class Table extends Map { constructor() { super(); this.hits = 0; } get(k) { this.hits++; return super.get(k); } } var t = new Table(); t.set(1, 2); put(t.get(1)); put(t.hits); put(t.size);
class Thing extends Object { constructor() { super(1); this.x = 1; } } show(new Thing()); put(new Thing() instanceof Thing);`,
  ],
  [
    "fields and private members of parent and child, and setters on the way",
    `class P { x = 1; #p = 2; both() { return this.#p + this.x; } constructor() { put(Object.keys(this)); this.init(); } init() {} }
class Q extends P { y = this.x + 1; x = 5; #q = 3; constructor() { super(); this.sum = this.both() + this.#q; } init() { put(typeof this.y); this.early = 1; } }
show(new Q()); show(new Q());
Object.defineProperty(Shape.prototype, "s", { set(v) { put("setter" + v); }, get() { return 4; }, configurable: true });
show(new Square(1, 2)); put(new Square(1, 2).area()); delete Shape.prototype.s; show(new Square(1, 2));
Object.freeze(new Square(1, 2)); class Ice extends Shape { constructor() { super(1); Object.freeze(this); this.z = 1; } } fails(() => new Ice());`,
  ],
  [
    "more keys than a record holds, spread over the levels",
    `class W1 { constructor() { this.a = 1; this.b = 2; this.c = 3; this.d = 4; } }
class W2 extends W1 { constructor() { super(); this.e = 5; this.f = 6; this.g = 7; this.h = 8; } }
class W3 extends W2 { constructor(k) { super(); this.i = 9; this["key" + k] = k; this.a = 0; } } for (var i = 0; i < 4; i++) show(new W3(i));`,
  ],
];

describe("#9145 the construction of derived classes", () => {
  it.each(ROWS)(
    "%s",
    async (_, body) => {
      await agreesWithNode(`${SHAPES}${body}\n`, true, runnerOptions(), freshRealmOut);
    },
    SLOW,
  );

  it(
    "makes records, once per object",
    async () => {
      const result = await compileAfterRpc(SHAPES, { ...runnerOptions(), emitWat: true });
      expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
      const wat = result.wat!;
      expect(watFunctionNames(wat)).toContain("__create_compact_record");
      for (const arity of [2, 4])
        expect(watCallTargets(wat, watFunction(wat, `__construct:${arity}`))).toContain("__create_compact_record");
      expect(watCallTargets(wat, watFunction(wat, "Square_new"))).not.toContain("__create_compact_record");
    },
    SLOW,
  );
});
