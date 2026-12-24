// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8901 — `super` in classes on the standalone Prepared path. A `super` property is a Reference (`super-references.ts`):
// the home object in the class's record, asked for its [[Prototype]] at that moment, with the current `this` as the
// receiver, through every form of a reference. An arrow in a derived constructor captures the constructor's frame, so it
// can read `this` and run `super(…)`. Each compile takes seconds, so the sub-checks are batched.
import { afterEach, expect, it, vi } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";
import { agreesWithNode, freshRealmOut, runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;

const PRELUDE = `var r = [];
function print(v) { r.push(String(v)); }
function t(f) { try { return String(f()); } catch (e) { return e && e.constructor ? e.constructor.name : String(e); } }
`;

it.each([
  [
    "§13.3.7.3: every form of a super property in methods, accessors, statics, fields, static blocks, arrows and generators",
    `var log = "";
class A {
  constructor() { this.n = 5; }
  m(a, b) { return "Am" + this.n + a + b + arguments.length; }
  get g() { return "g" + this.n; }
  set s(v) { this.stored = "s" + v; }
  static m(a) { return "As" + this.name + a; }
  static get g() { return "sg" + this.name; }
}
A.prototype.p = 10;
class B extends A {
  constructor() { super(); this.n = 6; this.own = super.m(1); }
  m(a, b) { return "B" + super.m(a, b); }
  get g() { return "B" + super.g; }
  set s(v) { super.s = v + 1; }
  static m(a) { return "B" + super.m(a); }
  static get g() { return "B" + super.g; }
  arrow() { return [() => super.m(1), () => () => super.g].map((f) => { var r = f(); return typeof r === "function" ? r() : r; }).join(); }
  spread(...a) { return super.m(...a); }
  computed(k) { return super[k](7) + super["g"]; }
  comp() { super.p += 1; var a = this.p; super.p++; var b = this.p; var c = super.p--; var d = --super.p; return [a, b, c, d, this.p, A.prototype.p, Object.keys(this)].join("/"); }
  logical() { super.z ??= 3; super.p ||= 99; super.p &&= 44; return [this.z, this.p].join(); }
  destr() { [super.d1, super["d2"]] = [1, 2]; ({ x: super.d3 } = { x: 3 }); for (super.d4 of [8, 9]); return [this.d1, this.d2, this.d3, this.d4].join(); }
  opt() { return [super.nope?.(1), super.m?.(3), super.nope?.x, super.g?.length, (super.m)(4)].join(); }
  type() { return typeof super.m + typeof super.nope + (super.m === A.prototype.m) + ("" + super.p); }
  del() { delete super.x; }
  del2() { delete super[(log += "K", { toString() { log += "S"; return "x"; } })]; }
  chain() { var a = super.q = super.r = 5; return a + this.q + this.r; }
  void() { return void super.g; }
  cond() { return super.nope ? 1 : super.g ? 2 : 3; }
  *gen() { yield super.g; yield* [super.m(1)]; yield (() => super.g)(); }
  static { this.block = super.m("blk"); this.blockArrow = (() => super.g)(); }
  static f = super.m("fld");
  static fa = () => super.g;
  i = super.m("i");
  ia = () => super.m("ia");
  static set y(v) { super.y = v; }
}
var b = new B();
print(b.own); print(b.m(1, 2)); print(b.g); b.s = 4; print(b.stored);
print(B.m(3)); print(B.g); print(b.arrow()); print(b.spread(1, 2, 3)); print(b.computed("m"));
print(b.comp()); print(b.logical()); print(b.destr()); print(b.opt()); print(b.type());
print(t(() => b.del())); print(t(() => b.del2()) + log); print(b.chain()); print(b.void()); print(b.cond());
print([...b.gen()].join()); print(B.block + B.blockArrow + B.f + B.fa()); print(b.i); print(b.ia());
print(t(() => { B.y = 3; }));
print(t(() => B.prototype.m.call(undefined, 1))); print(B.prototype.m.call({ n: "o" }, 1));
print(B.prototype.comp.call({}));`,
  ],
  [
    "the property is looked up when it is read: a changed prototype, a null one, classes and literals inside a method",
    `var log = "";
class A { m() { return "A"; } static s() { return "As"; } }
class A2 { m() { return "A2"; } static s() { return "A2s"; } }
class B extends A { m() { return super.m(); } static s() { return super.s(); } base() { return super.constructor.name; }
  put() { return super[{ toString() { log += "k"; return "pp"; } }] = (log += "v", 6); }
  frozen() { super.zz = 1; }
  prim() { super.w = 1; }
}
var b = new B();
print(b.m()); print(B.s()); print(b.base());
Object.setPrototypeOf(B.prototype, A2.prototype);
print(b.m());
print(b.put() + b.pp + log); log = ""; 
print(t(() => B.prototype.frozen.call(Object.freeze({})))); print(t(() => B.prototype.prim.call(1))); print(t(() => B.prototype.prim.call(undefined)));
Object.setPrototypeOf(B.prototype, null); print(t(() => b.m())); print(t(() => b.frozen()));
class Base { constructor() { this.s = super.toString.call([]); } who() { return super.hasOwnProperty("s"); } static n() { return super.call === Function.prototype.call; } }
print(new Base().s); print(new Base().who()); print(Base.n());
class C1 { k() { return "key"; } v() { return "V"; } }
class C2 extends C1 {
  mk() { const self = this; class D { [super.k()]() { return "D" + super.toString.name; } static f = 1; [super.v()] = 7; } const d = new D(); return d.key() + d.V; }
  mk2() { return class extends super.constructor { v() { return "x" + super.v(); } }; }
  lit() { return { __proto__: { v() { return "P"; } }, a: super.v(), v() { return super.v(); }, w: () => super.v(), [super.k()]: 1 }; }
}
var c = new C2(); print(c.mk()); print(t(() => new (c.mk2())().v()));
var l = c.lit(); print(l.a + l.v() + l.w() + l.key);
class N extends null { static x() { return super.call; } y() { return super.y; } z() { super.y = 1; } }
print(typeof N.x()); print(t(() => N.prototype.y())); print(t(() => N.prototype.z()));
class Arr extends Array { push(x) { return super.push(x, x); } get length2() { return super.length; } }
var a = new Arr(); a.push(1); print(a.length + ":" + a.length2);
class E2 extends Error { toString() { return "E2 " + super.toString(); } }
print(new E2("boom").toString());
class Num { v() { return 5; } }
class Str extends Num { v() { var x = super.v() + 1; return x * 2; } }
Num.prototype.v = function () { return "s"; }; print(new Str().v()); 
class P1 { get x() { return this._x; } set x(v) { this._x = v * 2; } }
class P2 extends P1 { get x() { return super.x + 1; } set x(v) { super.x = v; } }
var p = new P2(); p.x = 4; print(p.x); p.x += 1; print(p.x);
print({ m() { delete super.x; } }.m === undefined);
print(t(() => ({ m() { delete super.x; } }).m())); print({ m() { super.h ??= 4; super.h++; return this.h; } }.m()); print({ m(...a) { return super.toString?.call(...a); } }.m([]));`,
  ],
  [
    "§13.3.7.1 and §9.1.1.3.4: super(…) and `this` in an arrow, before, in and after the construction",
    `var log = [];
class A { constructor(a) { log.push("A" + a); this.a = a; } m() { return "m" + this.a; } }
class Early extends A { constructor() { log.push(t(() => super.m())); log.push(t(() => this)); super(1); log.push(super.m()); } }
new Early();
class Arrow extends A { f = "field"; constructor() { const init = (x) => super(x); log.push(init(2) === this); log.push(this.a + this.f + (() => this.f)()); log.push(t(() => init(3))); log.push(this.a); } }
new Arrow();
class Late extends A { constructor(o) { o.f = () => super("late"); return o; } }
var o = {}; new Late(o); log.push(o.f().a); log.push(t(() => o.f()));
class Dflt extends A { constructor(x = super("d"), y = () => this.a) { log.push(x === this, y()); } }
new Dflt();
class Key extends A { constructor() { super[(log.push("never"), "x")]; } }
log.push(t(() => new Key()));
class Assign extends A { constructor() { super.x = (log.push("never2"), 1); } }
log.push(t(() => new Assign()));
class NoSuper extends A { constructor() { (() => { log.push("nothing"); })(); } }
log.push(t(() => new NoSuper()));
class Nested extends A { constructor() { super("n"); this.fn = function () { return this.z; }; this.o = { a: () => this.a, m() { return super.toString === Object.prototype.toString; } }; } }
var n = new Nested(); log.push(n.fn.call({ z: 9 }), n.o.a(), n.o.m());
function outer(q) {
  const extra = q + "!";
  class In extends A {
    g = () => super.m() + extra;
    #p = 1;
    constructor() { const go = () => { super(q); return () => super.m() + this.#p + extra; }; this.r = undefined === 1; go(); }
  }
  return In;
}
log.push(t(() => new (outer("in"))()));
function outer2(q) {
  const extra = q + "!";
  class In extends A {
    g = () => super.m() + extra;
    #p = 1;
    constructor() { const go = () => { super(q); return () => super.m() + this.#p + extra; }; this_ = go(); log.push(this_()); log.push(this.g()); }
  }
  return In;
}
var this_;
new (outer2("in"))();
class Obj { constructor() { return { over: 1 }; } }
class Ret extends Obj { x = super.toString; constructor() { const s = () => super(); s(); super.y = 5; log.push(this.over, this.y, this.x === Object.prototype.toString); } }
new Ret();
for (const l of log) print(l);`,
  ],
  [
    "super among other expressions, in private elements, over three levels, and writes that are refused",
    `class A { constructor() { this.c = 1; } m() { return "m" + this.c; } static s() { return "s"; } get acc() { return this; } set acc(v) { this.set = v; } }
// default parameter arrows, nested classes, a method inside a literal inside a class
class B extends A {
  d(f = () => super.m()) { return f(); }
  lit() { return { q: super.m(), get z() { return super.toString === Object.prototype.toString; }, n: { w: () => super.m() } }; }
  tryit() { try { return super.m(); } finally { this.c = 7; } }
  loop() { var s = ""; for (let i = 0; i < 3; i++) { const f = () => super.m() + i; s += f(); } return s; }
  sw(x) { switch (super.m()) { case "m1": return "one"; default: return x; } }
  tern(x) { return x ? super.m() : super.s; }
  chained() { return super.m().length + super.m().toUpperCase() + super.acc.c; }
  setret() { return (super.acc = 5) + this.set; }
  num() { super.count = 1; super.count += 2; super.count *= 3; super.count **= 2; super.str = "a"; super.str += 1; return this.count + this.str; }
  big() { super.bg = 5n; super.bg++; return String(this.bg); }
  inn() { return "m" in super.acc; }
  ne() { return new (super.constructor)().m(); }
  tpl() { return \`\${super.m()}-\${super.acc.c}\`; }
  arr() { return [super.m(), ...super.m()].join("|"); }
  obj() { const { length } = super.m(); return length; }
  par() { return (super.m)() + ((super.m))(); }
  comma() { return (0, super.m).call({ c: 3 }); }
}
var b = new B();
print(b.d()); var l = b.lit(); print(l.q + l.z + l.n.w()); print(b.loop()); print(b.sw(2)); print(b.tern(1) + b.tern(0)); print(b.chained());
print(b.setret()); print(b.num()); print(b.big()); print(b.inn()); print(b.ne()); print(b.tpl()); print(b.arr()); print(b.obj()); print(b.par()); print(b.comma()); print(b.tryit() + b.c);
// expression class with name, private methods and static private with super
var E = class Named extends A { #p() { return super.m() + "p"; } static #sp() { return super.s() + "sp"; } static r() { return this.#sp(); } r() { return this.#p(); } get #g() { return super.m(); } g() { return this.#g; } #f = super.m() + "f"; f() { return this.#f; } };
var e = new E(); print(e.r() + E.r() + e.g() + e.f());
// three levels, each with its own home
class T1 { v() { return "1"; } } class T2 extends T1 { v() { return "2" + super.v(); } } class T3 extends T2 { v() { return "3" + super.v(); } }
print(new T3().v()); print(T2.prototype.v.call(new T3()));
// getter on the prototype chain sees the receiver; data property is made on the receiver
class G { get r() { return this.k; } } class H extends G { k = 4; r2() { return super.r; } w() { super.data = 1; return Object.getOwnPropertyNames(this).join() + Object.getOwnPropertyDescriptor(this, "data").enumerable; } }
print(new H().r2()); print(new H().w());
// setter-less accessor and a read-only property of the parent refuse in class code
class R { get ro() { return 1; } } Object.defineProperty(R.prototype, "fix", { value: 1, writable: false });
class S extends R { a() { super.ro = 2; } b() { super.fix = 2; } } print(t(() => new S().a())); print(t(() => new S().b()));
// generator, async arrow
class Q extends A { *it() { const f = () => super.m(); yield f(); yield super.c; for (const x of [1, 2]) yield super.m() + x; } } print([...new Q().it()].join());
// super() in a conditional arrow, in try, twice through different arrows
class X extends A { constructor(w) { const s = () => super(); if (w) s(); else { try { s(); } finally { this.t = 1; } } print(this.t + t(() => super())); } } new X(1); new X(0);
class Y extends A { constructor() { var th = () => this; try { th(); } catch (e) { print(e.name); } super(); print(th() === this); return undefined; } } new Y();
class Z extends A { constructor() { super(); return 5; } } print(t(() => new Z()));
class PF extends A { x = 1; constructor(...a) { ((...z) => super(...z))(...a); print(this.x); } } new PF(1, 2);
var bases = [class { constructor() { this.who = "b1"; } }]; function mk(Base) { return class extends Base { who2() { return super.who + this.who; } constructor() { (() => super())(); } }; } print(new (mk(bases[0]))().who2());`,
  ],
  [
    "super of Set, Array, an error class and iterators",
    `class S extends Set { add(x) { return super.add(x * 2); } has(x) { return super.has(x * 2); } } var s = new S(); s.add(1); print([...s].join() + s.has(1) + s.size);
class Ar extends Array { w() { super[2] = 5; super.length = 1; return this.length + ":" + this[2]; } map(f) { return super.map(f); } } var a = new Ar(); print(a.w()); a.push(4, 5); print(a.map((x) => x + 1).join()); print(a.map((x) => x) instanceof Ar);
class Fr { m() { super.a = 1; } } var fr = Object.preventExtensions(new Fr()); print(t(() => fr.m()));
class I { [Symbol.iterator]() { return [1, 2][Symbol.iterator](); } get [Symbol.toStringTag]() { return "I"; } } class J extends I { *[Symbol.iterator]() { yield 0; yield* super[Symbol.iterator](); } ts() { return super[Symbol.toStringTag] + super.toString(); } } print([...new J()].join()); print(new J().ts());`,
  ],
  [
    "a borrowed method, the order of a store, a super reference as its own key, and homes of a factory's classes (#8947)",
    `var log = [];
class A { who() { return "A"; } m(x) { return "A.m" + x + this.n; } static s() { return "S" + this.name; } get g() { return this.tag; } }
A.prototype.v = "pv";
class X { who() { return "X"; } }
class B extends A {
  constructor() { super(); this.n = 1; this.c = super.m(0); }
  who() { return super.who(); }
  recv() { return super.g; }
  k(name) { return super[name]; }
  w() { super.own = 4; return Object.prototype.hasOwnProperty.call(this, "own") + ":" + this.own; }
  viaArrow() { return (() => (() => super.m(2))())(); }
  static viaArrow() { return (() => super.s())(); }
}
var b = new B(), other = { tag: "other", who: B.prototype.who, recv: B.prototype.recv };
print([b.who(), b.c, b.k("v"), b.k("missing"), b.w(), b.viaArrow(), B.viaArrow(), other.who(), other.recv()].join());
Object.setPrototypeOf(B.prototype, X.prototype);
print(b.who() + other.who());
var key = { toString() { log.push("key"); return "p"; } };
class P { m() { return super[key]; } put() { super[(log.push("lhs"), key)] = (log.push("rhs"), 2); return this.p; } }
Object.setPrototypeOf(P.prototype, { p: "found" });
log.push(new P().m(), new P().put());
class C extends A { constructor() { super[super()]; } }
class D extends A { constructor() { super(); this.n = "d"; this.v = super.m(1) + super["m"](2); } }
log.push(t(() => new C()), new D().v);
class Del extends A { d() { return delete super.x; } e() { return delete super[(log.push("k"), "x")]; } }
log.push(t(() => new Del().d()), t(() => new Del().e()), "x" in A.prototype);
print(log.join());
function make(n) {
  return class extends A { constructor() { super(); this.n = n; } m(x) { return "inner>" + super.m(x); } f() { return [1].map((x) => super.m(x)).join(); } };
}
var F5 = make(5), F6 = make(6);
print([new F5().m(0), new F6().f(), new F5().f()].join());
var o = { __proto__: { m() { return "base" + this.k; } }, k: 1, m() { return "o>" + super.m(); }, a() { return (() => super.m())(); }, d() { delete super.k; } };
class Beside { m() { return [o.m(), o.a(), t(() => o.d()), o.k].join(); } }
print(new Beside().m());`,
  ],
  [
    "built-in methods of Object.prototype through a class's home, by name, computed, static and in a field",
    `class K { constructor() { this.s = super.toString.call(1); } a() { return super.toString(); } b() { return super.hasOwnProperty("s"); } c() { return super.valueOf() === this; } static d() { return super.hasOwnProperty("d"); } e(k) { return super[k](); } f() { return (() => super.isPrototypeOf({}))(); } g() { return super.propertyIsEnumerable("s"); } h = super.toString(); }
var k = new K(); print(k.s); print(k.a()); print(k.b()); print(k.c()); print(K.d()); print(k.e("toString")); print(k.f()); print(k.g()); print(k.h);`,
  ],
  [
    "a store through super on a primitive this calls an inherited setter; without one, class code gets the TypeError",
    `var log = [];
class A {
  get acc() { "use strict"; log.push("get " + typeof this); return 5; }
  set acc(v) { log.push("set " + typeof this + v); }
  get ro() { return 1; }
}
A.prototype.data = 1;
class B extends A {
  put(v) { super.acc = v; return "ok"; }
  key(k, v) { super[k] = v; return "ok"; }
  add() { return super.acc += 2; }
  inc() { return super.acc++ + "," + --super.acc; }
  or() { super.acc &&= 9; return "ok"; }
  nul() { super.acc ??= 9; return "none"; }
  destr() { [super.acc] = [3]; return "ok"; }
  ro() { super.ro = 2; }
  data() { super.data = 2; }
  miss() { super.miss = 2; }
}
for (const v of [1, "s", true, 1n, Symbol("q")]) {
  const c = (n, ...a) => t(() => B.prototype[n].call(v, ...a));
  print([c("put", 1), c("key", "acc", 2), c("add"), c("inc"), c("or"), c("nul"), c("destr"), c("ro"), c("data"), c("miss")].join());
}
for (const v of [null, undefined]) print(["put", "add", "inc", "data", "miss"].map((n) => t(() => B.prototype[n].call(v, 1))).join());
print(log.join("|"));`,
  ],
  [
    "the same in object literals, from sloppy and strict methods to sloppy and strict setters",
    `var log = [];
var base = { get acc() { log.push("get " + typeof this); return 5; }, set acc(v) { log.push("set " + typeof this + v); },
  get strict() { "use strict"; return typeof this; }, set strict(v) { "use strict"; log.push("strict " + typeof this + v); }, get ro() { return 1; }, data: 1 };
Object.defineProperty(base, "fix", { value: 1, writable: false });
var sloppy = { __proto__: base,
  put(v) { super.acc = v; return "ok"; }, st(v) { super.strict = v; return "ok"; }, add() { return super.acc += 2; }, inc() { return super.acc++; },
  own() { super.data = 2; return "ok"; }, miss() { super.miss = 2; return "ok"; }, ro() { super.ro = 2; return "ok"; }, fix() { super.fix = 2; return "ok"; }, self() { return typeof this; } };
var strict = { __proto__: base,
  put(v) { "use strict"; super.acc = v; return "ok"; }, st(v) { "use strict"; super.strict = v; return "ok"; }, add() { "use strict"; return super.acc += 2; }, inc() { "use strict"; return super.acc++; },
  own() { "use strict"; super.data = 2; return "ok"; }, miss() { "use strict"; super.miss = 2; return "ok"; }, ro() { "use strict"; super.ro = 2; return "ok"; }, fix() { "use strict"; super.fix = 2; return "ok"; }, self() { "use strict"; return typeof this; } };
for (const o of [sloppy, strict]) for (const v of [1, "s", true, 1n, Symbol("q"), {}]) {
  print(["self", "put", "st", "add", "inc", "own", "miss", "ro", "fix"].map((n) => t(() => o[n].call(v, 1))).join());
}
print(log.join("|"));`,
  ],
  [
    "new.target beside super: none in a member called through super, the outermost class in an arrow's super(…)",
    `var seen = "unset";
class A { constructor() { this.t = new.target; } get attr() { seen = new.target; return "attr"; } m() { return new.target; } }
class B extends A { constructor() { (() => super())(); print(super.attr + seen); print(super.m()); print((() => new.target === this.t)()); } }
class C extends B {}
print(new B().t === B); print(new C().t === C);`,
  ],
])(
  "%s",
  (_label, source) =>
    agreesWithNode(`${PRELUDE}${source}\nvar out = r.join("\\n");`, false, runnerOptions(), freshRealmOut),
  SLOW,
);

// V8 converts the key before it asks the home for its [[Prototype]], and converts it twice for `super[key]++`; the
// specification does neither (§13.3.7.1 step 7, §6.2.5.5 GetValue step 3.c), so its answer is asserted.
it(
  "takes the base before it converts the key, and converts the key of an update once",
  async () => {
    const source = `var log = "";
class A { m() { return "A"; } }
class A2 { m() { return "A2"; } }
class B extends A {
  order() { return super[(log += "1", { toString() { log += "3"; Object.setPrototypeOf(B.prototype, A2.prototype); return "m"; } })](log += "4"); }
  update() { return super[{ toString() { log += "k"; return "n"; } }]++; }
}
class N extends null {
  get(k) { return super[(log += "g", k)]; }
  put(k) { super[(log += "l", k)] = (log += "r", 1); }
}
var key = { toString() { log += "k"; return "p"; } };
function name(f) { try { f(); } catch (e) { return e.constructor.name; } }
var out = [new B().order(), log, log = "", new B().update(), log, log = ""].join();
out += [name(() => N.prototype.get(key)), name(() => N.prototype.put(key)), log].join();
if (out !== "A,134,,NaN,k,TypeError,TypeError,glr") throw 1;`;
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  },
  SLOW,
);

it(
  "keeps super in async methods, async generators and async arrows",
  () =>
    printsAsNode(`class A { constructor(a) { this.a = a; } m() { return "m" + this.a; } }
class B extends A {
  async m() { await null; const v = super.m(); await (async () => { await null; print("arrow " + super.m()); })(); return v; }
  async *g() { yield super.m(); }
}
var b = new B("z");
b.m().then((v) => { print(v); return b.g().next(); }).then((v) => { print(v.value); });`),
  SLOW,
);
