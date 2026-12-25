// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8995 — on the standalone Prepared path the code around a class owns the functions that its `extends` expression and
// its computed keys make, as it evaluates both. Each compile takes seconds, so the sub-checks are batched.
import { afterEach, expect, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;

it.each([
  [
    "a heritage that makes a function or a class",
    `var out = "";
function thrown(f) { try { f(); return "none"; } catch (e) { return e.constructor.name; } }
class A extends (() => class { a() { return 1; } })() { b() { return 2; } }
class B extends class { b() { return 3; } } {}
class F extends function () { this.q = 4; } {}
class D extends (() => class { constructor(x) { this.x = x; } })() { constructor() { super(5); this.y = 6; } }
class K { constructor() { this.k = 7; } }
class M extends ((Base) => class extends Base { m() { return "m" + this.k; } })(K) {}
class O extends { f() { return class { z() { return 8; } }; } }.f() {}
var d = new D();
out += [new A().a(), new A().b(), new B().b(), new F().q, d.x, d.y, new M().m(), new O().z()];
out += thrown(() => class extends (() => {}) {}) + thrown(() => class extends (async () => {}) {});
out += thrown(() => class extends (function* () {}) {});`,
  ],
  [
    "a computed key that makes a function or a class",
    `var log = [], n = 0;
class C {
  [(() => "k")()]() { return 1; }
  [async () => {}]() { return 2; }
  [(() => "f" + n++)()] = 3;
  static [(() => "s" + n++)()] = 4;
  [class { static toString() { return "z"; } }]() { return 5; }
  [(function () { return this === undefined ? "strict" : "sloppy"; })()]() { return 6; }
  get [(() => "g")()]() { return 7; }
}
var c = new C();
class E extends (log.push("heritage"), class {}) {
  [(() => (log.push("key"), "a"))()]() {}
  static [(() => (log.push("static key"), "b"))()] = log.push("static value");
}
var out = [c.k(), c[async () => {}](), c.f0, C.s1, c.z(), c.strict(), c.g, log].join();`,
  ],
  [
    "a function in a head closes over what is around the class",
    `var out = "";
function around(n) { return class extends (function () { return class { v() { return n; } }; })() {}; }
function keyed(p) { return class { [((a) => a + p)("x")]() { return p; } }; }
var made = [];
for (let i = 0; i < 2; i++) made.push(class extends (() => class { v() { return i; } })() {});
out += [new (around(1))().v(), new (around(2))().v(), new (keyed(3))().x3(), new made[0]().v(), new made[1]().v()];
(function () {
  var self;
  class T extends (() => { self = this.t; return class {}; })() {}
  out += self;
}).call({ t: "this" });
class P { #p = 4; m() { return new (class extends ((o) => { var p = o.#p; return class { r() { return p; } }; })(this) {})().r(); } }
class S { static { class D extends (() => class { a() { return 5; } })() {} out += new D().a(); } }
class N { f = class { [(() => "k")()]() { return 6; } }; }
function byDefault(a = class { [(() => "k")()]() { return 7; } }) { return new a().k(); }
function* g() { class C extends (yield 8, () => {}, class { q() { return 9; } }) {} yield new C().q(); }
out += new P().m() + "" + new (new N().f)().k() + byDefault() + [...g()];`,
  ],
  [
    "an object of a program with a derived class converts by the methods of Object.prototype",
    `class G {}
class F extends G {}
class T extends G { toString() { return "t"; } }
class V extends G { valueOf() { return 3; } }
var o = { toString() { return "o"; } };
var out = [new F() + "", o + "", new T() + "", new V() + 1, [new V() + 2] + "", new F() == "[object Object]"].join();`,
  ],
  [
    "a computed key of any member reads the `this` of the derived constructor around the class",
    `class A { constructor() { this.x = "key"; } }
class B extends A {
  constructor() {
    super();
    class C { [this.x]() { return 1; } static get [this.x + "s"]() { return 2; } }
    this.r = [new C().key(), C.keys, new (class { get [this.x]() { return 3; } })().key];
  }
}
var out = new B().r.join();`,
  ],
  [
    "a function in a head is strict code and reads the class's own binding in its TDZ",
    `var sloppyThis, early, later, assigned;
class C extends (
  (function () { sloppyThis = this; })(),
  (() => { try { C; } catch (e) { early = e.constructor.name; } })(),
  (() => { try { undeclared8995 = 1; } catch (e) { assigned = e.constructor.name; } })(),
  (later = () => C),
  class {}
) {}
var out = [sloppyThis, early, assigned, later() === C].join();`,
  ],
  [
    "`super` and `this` of the member around the class, read by a function in its head",
    `
class P { constructor() { this.k = "p"; } n() { return Object; } }
class M extends P { n() { return class extends (() => super.n())() {}; } }
class D extends P { constructor() { super(); class C { [(() => this.k)()]() {} } this.names = Object.getOwnPropertyNames(C.prototype); } }
var out = [Object.getPrototypeOf(new M().n()) === Object, new D().names].join();`,
  ],
])("%s", (_label, source) => agreesWithNode(source, true, runnerOptions()), SLOW);

// (#9075) Only the text is unknown, so the program stops at the call and runs without it.
it(
  "stops at a direct `eval` of an unknown text in a function in the head of a class a method holds",
  async () => {
    const source = "class Q { n() { return class { [(() => eval(String(Math.random())))()]() {} }; } }\n";
    await abortsAtRunTime(source + "new Q().n();", runnerOptions());
    await agreesWithNode(source + "var out = typeof Q.prototype.n;", true, runnerOptions());
  },
  SLOW,
);
