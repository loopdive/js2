// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8458 — private fields on the standalone Prepared path. The object holds their values in its list of private
// elements, which nothing in the program can reach. The initializer unit of the placement adds the fields in order with
// the public ones. Each compile takes seconds, so the sub-checks are batched.
import { afterEach, expect, it, vi } from "vitest";
import type { IrInstr, IrValueId } from "../src/ir/nodes.js";
import { legalizeFreshOrdinaryRecordWrites } from "../src/ir/program/dynamic-fresh-ordinary-record.js";
import { agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;

it.each([
  [
    // §7.3.28 PrivateFieldAdd, §7.3.30 PrivateGet step 3, §7.3.31 PrivateSet step 3; §8.4.5 NamedEvaluation with `#f`.
    "instance and static fields through every form of a reference; no property anywhere",
    `var r = [];
function t(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }
class C {
  #x; #y = 1; #f = () => this.#y; #g = function () {}; z = this.#y + 1; static #s = 5; static #t;
  constructor(a) { if (a) this.#x = a; }
  get() { return this.#x; }
  inc() { this.#y++; this.#y += 2; return [this.#y, this.#y--, --this.#y].join("/"); }
  names() { return this.#f.name + this.#g.name; }
  call() { return this.#f(); }
  receiver() { this.#x = function () { return this; }; return this.#x() === this; }
  destr() { [this.#x, this.#y] = [8, 9]; ({ a: this.#x = 3 } = {}); return this.#x + "" + this.#y; }
  static has(o) { return #x in o; }
  static st() { return [C.#s, C.#t, C.#s = 7, this.#s].join("/"); }
  static read(o) { return o.#x; }
  static write(o, v) { return o.#x = v; }
}
var c = new C(4), d = new C();
r.push(c.get(), d.get(), c.inc(), c.names(), c.call(), c.z, C.has(c), C.has({}), C.has(C), C.st(), C.read(c), C.write(c, 6), c.get(), d.get(), c.destr(), c.receiver());
r.push(t(() => C.read({})), t(() => C.write({}, 1)), t(() => C.read(null)), t(() => C.has(1)), Reflect.ownKeys(c).join("."), Reflect.ownKeys(C).join("."));
class E extends C {}
r.push(t(() => E.st()));
var out = r.join();`,
  ],
  [
    // §7.3.34 InitializeInstanceElements: methods first, then the fields in order; §7.3.28 step 3: a second add throws.
    "fields are added in element order: one read before it is added, or added twice, is a TypeError",
    `var log = [];
function L(v) { log.push(v); return v; }
class B { constructor(o) { return o; } }
class C extends B {
  a = L("a"); #p = L("p") + (#late in this); #m() { return this.#p; } b = this.#m(); #q = this.#p + L("q"); #late = 1; c = this.#q;
  static g(o) { return [o.#p, o.#q, o.b, o.c].join("/"); }
}
var o = {};
new C(o);
log.push(C.g(o));
try { new C(o); } catch (e) { log.push(e.constructor.name); }
class T { x = this.#y; #y = 1; }
try { new T(); } catch (e) { log.push(e.constructor.name); }
var out = log.join();`,
  ],
  [
    "a Proxy takes a private field without a trap, and a frozen object keeps and writes its own",
    `var traps = 0, r = [];
class B { constructor(o) { return o; } }
class C extends B { #x = 2; static g(o) { return o.#x; } static s(o) { o.#x = 5; return o.#x; } }
var frozen = {};
new C(frozen);
Object.freeze(frozen);
r.push(C.g(frozen), C.s(frozen));
var p = new Proxy({}, new Proxy({}, { get() { traps += 1; } }));
new C(p);
r.push(C.g(p));
try { C.g(new Proxy(frozen, {})); } catch (e) { r.push(e.constructor.name); }
var out = r.join() + traps;`,
  ],
  [
    "each evaluation of a class has fields of its own",
    `var cs = [];
for (var i = 0; i < 2; i++) cs.push(class { #v = i; static g(o) { return o.#v; } static h(o) { return #v in o; } });
var a = new cs[0](), b = new cs[1](), r = [cs[0].g(a), cs[1].g(b), cs[0].h(b)];
try { cs[0].g(b); } catch (e) { r.push(e.constructor.name); }
var out = r.join();`,
  ],
  [
    // §7.3.28 step 3 is per field and after its initializer: what a throw or an inner construction added stays.
    "an initializer that throws or constructs again leaves the fields added before",
    `var r = [], n = 0, m = 0, kept, o = {};
function t(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }
class A { constructor() { return kept || (kept = this); } }
class B extends A {
  #a = n++; #b = (() => { if (n < 2) throw new RangeError(); return 5; })();
  static a(o) { return o.#a; } static b(o) { return o.#b; }
}
r.push(t(() => new B()), B.a(kept), t(() => B.b(kept)), t(() => new B()), n);
class P { constructor(o) { return o; } }
class C extends P { #x = m++ ? 1 : (new C(o), 2); y = 3; static x(o) { return o.#x; } }
r.push(t(() => new C(o)), C.x(o), o.y, m);
var out = r.join();`,
  ],
  [
    // §15.7.14 step 31: the static fields are the class's alone; the class can be an instance of itself too.
    "static fields: read early, holding the class, not inherited, beside the instance ones on the same object",
    `var r = [];
function t(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }
class P { constructor(o) { return o; } }
class C extends P {
  static early = t(() => this.#s); static #s = C; #i = 1;
  static s(o) { return o.#s === C; } static i(o) { return o.#i; } static self() { return this.#s === C; }
}
class D extends C {}
r.push(C.early, C.self(), t(() => D.self()), t(() => C.i(C)));
new C(C);
r.push(C.i(C), C.s(C), t(() => C.s(new C({}))));
var out = r.join();`,
  ],
  [
    "null, undefined and the class are values; ten derived classes keep theirs apart; another object returned has none",
    `var r = [], other = {}, made;
class V { #a = null; #b; get() { return [this.#a === null, this.#b === undefined]; } set(v) { this.#a = v; return this.#a === v; } }
var v = new V();
r.push(v.get(), v.set(undefined), v.set(null), v.set(V));
${Array.from({ length: 10 }, (_, i) => `class F${i}${i ? ` extends F${i - 1}` : ""} { #m = ${i}; #k = this.#m * 2; f${i}() { return this.#m + this.#k; } static has(o) { return #m in o; } }`).join("\n")}
var f = new F9();
r.push([f.f0(), f.f4(), f.f9()], F3.has(new F3()), F4.has(new F3()));
class A { #a = 1; static has(o) { return #a in o; } }
class B extends A { #b = 2; constructor() { super(); made = this; return other; } static has(o) { return #b in o; } }
r.push(new B() === other, B.has(other), B.has(made), A.has(made), A.has(other));
var out = r.join();`,
  ],
  [
    "beside computed keys, accessors, generators and closures",
    `var k = "a";
class B { constructor() { this.b = 1; } }
class C extends B {
  #x = this.b; [k] = this.#x + 1; static #s = 2; static [k + 1] = C.#s;
  set v(a) { this.#x = a; } get v() { return this.#x; }
  *g() { yield this.#x; this.#x = 7; yield this.#x; }
  loop() { var s = ""; for (this.#x = 0; this.#x < 3; this.#x++) s = s + this.#x; return s; }
  o = { m: () => this.#x };
  constructor() { super(); this.c = this.#x; }
}
var c = new C(), r = [c.a, C.a1, c.c, Object.keys(c).join(".")];
c.v = 9;
for (var x of c.g()) r.push(x);
r.push(c.o.m(), c.loop(), c.v);
var out = r.join();`,
  ],
  [
    // #8329: the initializers of these classes are closures.
    "a nested class: each evaluation's fields are its own; derived, in another class's member, and unread",
    `function make(n) {
  return class C {
    #x = n; static #s = n * 2; f = () => this.#x;
    get() { return this.#x; } set(v) { this.#x = v; return ++this.#x; } static s() { return C.#s; }
    static has(o) { return #x in o; }
  };
}
function call(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }
function derived(P) {
  class D extends P { #m = this.q; y = this.#m; constructor() { super(); this.z = this.#m + 1; } }
  class E extends P { #a = this.q * 2; r() { return this.#a; } }
  var d = new D();
  return [d.y, d.z, new E().r()].join();
}
class P { q = 3; }
class O {
  #p = "p";
  go() { var self = this; class I { #q = self.#p + "q"; r() { return self.#p + this.#q; } } return new I().r(); }
}
function unread() { class C { static #x; } class D { #y; } class E { static #z = 1; } return "ran"; }
var A = make(1), B = make(5), a = new A(), b = new B();
var out = [a.get(), b.get(), a.set(7), a.f(), A.s(), B.s(), A.has(a), A.has(b), call(() => a.get.call(b)),
  derived(P), new O().go(), unread()].join();`,
  ],
])("%s", async (_label, body) => agreesWithNode(body, true, runnerOptions()), SLOW);

it(
  "private names in async functions: before and after an await, in a class made there, a wrong receiver rejects",
  async () =>
    printsAsNode(`class C {
  #x = 1; #late = async (a) => (await a) + this.#x;
  #add(a, b) { return this.#x + a + b; }
  static use = async function (o) {
    o.#x += await 10; o.#x++;
    var r = o.#add(await 1, await 2);
    (await o).#x = await 7;
    return [r, o.#x, await o.#late(1)].join();
  };
  static call = async function (o) { await 0; return o.#add(); };
  static write = async function (o) { await 0; o.#add = 1; };
}
var f = async function (k) {
  let n = await k;
  class D { #x = n; #m() { return this.#x + k; } set #g(v) { this.#x = v; } static #s() { return "s" + n; }
    run() { this.#g = this.#x + 1; return [this.#m(), D.#s(), #x in this].join(); } }
  const d = new D(); const r = d.run();
  await 0;
  return r + "|" + d.run();
};
C.use(new C()).then((v) => print(v));
C.call({}).catch((e) => print(e.name)); C.write(new C()).catch((e) => print(e.name));
f(3).then((v) => print(v));
print("sync");`),
  600_000,
);

it("refuses a private name in a field's computed key at select", async () => {
  const source = "class C { static #m = 1; static [#m in {}] = 1; }";
  expect(await refusal(source, runnerOptions())).toContain("has a private name in a computed key");
});

it("legalizes a run longer than an argument list may be, as thousands of fields make", () => {
  const lowered: IrInstr[] = new Array(300_000).fill({ kind: "const" });
  const fresh = () => 0 as IrValueId;
  expect(legalizeFreshOrdinaryRecordWrites([], new Map(), fresh, () => lowered)).toHaveLength(lowered.length);
});
