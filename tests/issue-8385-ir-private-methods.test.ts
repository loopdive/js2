// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8385 — private methods and accessors on the standalone Prepared path. The class's record keeps their function
// objects, and an object lists the records of the classes that initialized it (`private-element-bodies.ts`): nothing the
// program can reach. The initializer unit adds the record before the fields. Each compile takes seconds, so the
// sub-checks are batched.
import { printsAsNode } from "./helpers/prepared-print-agreement.js";
import { afterEach, expect, it, vi } from "vitest";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;

it.each([
  [
    // §13.3.2 MakePrivateReference, §7.3.30 PrivateGet step 4: a method's [[Value]]; §10.2.9 SetFunctionName with `#m`.
    "a private method called, read and passed on: its name, one function per class, no property anywhere",
    `var calls = 0;
class C {
  #m(a) { calls += 1; return a + 1; }
  static #s(a) { return a * 2; }
  run(x) { return this.#m(x); }
  get fn() { return this.#m; }
  static twice(x) { return this.#s(x); }
  viaArrow(x) { var f = () => this.#m(x); return f(); }
}
var c = new C(), r = [];
function t(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }
r.push(c.run(1), c.fn.name, c.fn.length, c.fn === new C().fn, C.twice(4), c.viaArrow(5), calls);
r.push(t(() => c.run.call({}, 1)), t(() => c.run.call(null, 1)), t(() => c.run.call(5, 1)), t(() => c.run.call(undefined, 1)), t(() => C.twice.call(c, 1)));
r.push(Object.getOwnPropertyNames(C.prototype).join("."), Reflect.ownKeys(c).length, Reflect.ownKeys(C).join("."), t(() => new c.fn()), typeof c["#m"]);
var out = r.join();`,
  ],
  [
    // §7.3.30 steps 5 and 6 and §7.3.31 PrivateSet steps 4 and 5: no [[Get]], no [[Set]] and a method are a TypeError.
    "accessors through every form of a reference; a missing half and a write to a method are a TypeError",
    `var log = "", r = [];
function t(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }
class C {
  get #g() { log += "g"; return this.base; }
  set #s(v) { log += "s" + v; }
  get #b() { log += "B"; return this.base; }
  set #b(v) { log += "b" + v; this.base = v; }
  #m() {}
  static get #sg() { return "sg" + this.name; }
  static set #sg(v) { log += "S" + v; }
  constructor() { this.base = 1; }
  readG() { return this.#g; }
  writeG(v) { this.#g = v; }
  readS() { return this.#s; }
  writeS(v) { return this.#s = v; }
  writeM(v) { this.#m = v; }
  compM() { this.#g += (log += "R", 1); }
  both() { this.#b += 2; var a = this.#b++; var b = ++this.#b; return [a, b, this.#b, (this.#b *= 3)].join("/"); }
  destr() { [this.#b] = [40]; ({ x: this.#b } = { x: this.base + 1 }); return this.base; }
  rest() { [...this.#b] = [1, 2]; return this.base.length; }
  loop() { var n = ""; for (this.#b of [7, 8]) n += this.base; return n; }
  forin() { return 1; } 
  static st() { this.#sg = 5; return C.#sg; }
  ty() { return typeof this.#b + typeof this.#m; }
  disc() { this.#b, this.#m(), void this.#b; if (this.#b) this.#m(); }
}
var c = new C();
r.push(c.readG(), t(() => c.writeG(1)), t(() => c.readS()), c.writeS(3), t(() => c.writeM(1)), t(() => c.compM()));
r.push(c.both(), c.destr(), c.rest(), c.loop(), c.forin(), C.st(), c.ty(), t(() => c.disc()));
r.push(t(() => c.readG.call({})), t(() => c.writeS.call({}, 1)), t(() => C.st.call(c)));
var out = r.join() + log;`,
  ],
  [
    // §13.10.1: if rVal is not an Object, throw a TypeError; else PrivateElementFind.
    "`#x in o` asks for the private name and is a TypeError for a value that is no object",
    `var r = [];
function t(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }
class C {
  #m() {}
  get #a() { throw 1; }
  static #s() {}
  static has(o) { return #m in o; }
  static hasA(o) { return #a in o; }
  static hasS(o) { return #s in o; }
  static neg(o) { return !(#m in o); }
}
class D { #m() {} static has(o) { return #m in o; } }
class E extends C {}
var c = new C();
var frozen = Object.freeze(new C());
r.push(C.has(c), C.hasA(c), C.has({}), C.has(C), C.hasS(C), C.hasS(c), C.neg(c), D.has(c), C.has(new D()), C.has(new E()), C.hasS(E));
r.push(t(() => C.has(1)), t(() => C.has("s")), t(() => C.has(null)), t(() => C.has(undefined)), t(() => C.has(Symbol())), t(() => C.has(true)), C.has(function () {}), C.has([]), C.has(new Proxy(c, {})), C.has(frozen), C.has(C.prototype));
var out = r.join();`,
  ],
  [
    // §7.3.34 InitializeInstanceElements steps 2 and 3; §7.3.29 PrivateMethodOrAccessorAdd step 3: a second add is a TypeError.
    "an object a base constructor returns gets the methods once, before the fields, even when frozen",
    `var r = [];
function t(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }
var shared = {};
class Base { constructor(o) { return o; } }
class C extends Base { #m() { return 7; } x = this.#m(); static call(o) { return o.#m(); } }
class D extends Base { #m() { return 8; } constructor(o) { super(o); this.y = this.#m(); } static call(o) { return o.#m(); } }
r.push(t(() => new C(shared) === shared), t(() => new C(shared)), C.call(shared), shared.x);
r.push(t(() => new D(shared) === shared), t(() => new D(shared)), D.call(shared), shared.y);
r.push(t(() => D.call({})));
var fz = Object.freeze({});
r.push(t(() => new D(fz)));
class F extends Base { #m() { return 9; } static call(o) { return o.#m(); } }
new F(fz); r.push(F.call(fz));
var out = r.join();`,
  ],
  [
    // §15.7.14 step 6: every evaluation makes new Private Names.
    "two evaluations of one class have distinct brands and function objects",
    `var r = [], cs = [];
function t(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }
for (var i = 0; i < 2; i++) cs.push(class { #m() { return "m"; } static call(o) { return o.#m(); } static has(o) { return #m in o; } get f() { return this.#m; } });
var a = new cs[0](), b = new cs[1]();
r.push(cs[0].call(a), cs[1].call(b), t(() => cs[0].call(b)), cs[0].has(b), cs[1].has(b), a.f === b.f);
var out = r.join();`,
  ],
  [
    // §15.7.14 step 6: the inner Private Environment Record has names of its own.
    "a class and its subclass declare the same private name",
    `class A { #x() { return "A"; } get v() { return this.#x(); } static h(o) { return #x in o; } }
class B extends A { #x() { return "B"; } get w() { return this.#x(); } static h(o) { return #x in o; } }
var b = new B(), a = new A();
var out = String([b.v, b.w, a.v, A.h(b), B.h(b), B.h(a), A.h(a)].join());`,
  ],
  [
    // §13.3.6.1 and §6.2.5.5 GetValue: the callee's value is read before the arguments; §6.2.5.6 PutValue after the right side.
    "methods are there before the first field; the receiver, then the arguments, then the brand check",
    `var log = "";
function t(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }
class C {
  a = (log += "a" + this.#m(), 1);
  #m() { return "M"; }
  static s = (log += "s" + C.#n(), 2);
  static #n() { return "N"; }
  constructor() { log += "c" + this.#m() + this.a; }
}
new C();
function rec2() { log += "recv"; return o; }
class O { #m(x) { return x; } #ro() {} f() { return rec2().#m((log += "arg", 1)); } g() { ({}).#m((log += "NO", 1)); } h() { ({}).#ro = (log += "rhs", 1); } }
var o = new O();
var out = [o.f(), t(() => o.g()), t(() => o.h()), log].join();`,
  ],
  [
    // §6.2.10: a PrivateElement is no property, so §10.5 has no trap for one.
    "a Proxy has only the private names it was given, and no trap runs",
    `var traps = [];
function t(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }
var h = new Proxy({}, { get(_, k) { traps.push(k); return undefined; } });
class C { #m() { return 1; } get #g() { return 2; } static m(o) { return o.#m(); } static g(o) { return o.#g; } }
var c = new C(), p = new Proxy(c, h);
class Ret { constructor(o) { return o; } }
class W extends Ret { #w() { return 3; } static w(o) { return o.#w(); } }
var q = new Proxy({}, h); new W(q);
var out = [t(() => C.m(p)), t(() => C.g(p)), W.w(q), traps.length].join();`,
  ],
  [
    // §15.5.4 MethodDefinitionEvaluation of a GeneratorMethod with a private name.
    "private generator methods, static ones too",
    `function it(g) { var s = ""; for (var v of g) s += v + ","; return s; }
class C {
  *#g(n) { yield n; yield* this.#h(); return 1; }
  *#h() { yield "h"; }
  static *#sg() { yield this.name; }
  run() { return it(this.#g(4)); }
  *pub() { yield* this.#g(5); yield this.#h.name; }
  static run() { return it(this.#sg()); }
  proto() { return Object.getPrototypeOf(this.#g()) === this.#g.prototype; }
}
var out = [new C().run(), it(new C().pub()), C.run(), new C().proto()].join("|");`,
  ],
  [
    "references in closures, object literals, generators, parameters and field initializers",
    `class C {
  #m(x) { return x + this.k; }
  k = 10;
  nested() { var self = this; return function () { return (() => self.#m(1))(); }; }
  lit() { var self = this; return { get v() { return self.#m(2); }, w() { return self.#m(3); } }; }
  hoist() { var self = this; return f(4); function f(a) { return self.#m(a); } }
  gen() { var self = this; return (function* () { yield 15; })().next().value; }
  dflt(a = this.#m(6)) { return a; }
  tryy() { try { return this.#m(7); } finally { this.k = 1; } }
  field = () => this.#m(8);
}
class D extends C { #m(x) { return "d" + x; } d() { return this.#m(1); } constructor(a = 1) { super(); this.z = this.#m(a); } }
var c = new C(), d = new D();
var out = [c.nested()(), c.lit().v, c.lit().w(), c.hoist(), c.gen(), c.dflt(), c.field(), c.tryy(), d.d(), d.z, d.field(), d.dflt()].join();`,
  ],
  [
    "a private method is strict and no constructor; it is read and called with another receiver",
    `class C { #m(a, b = 1) {} get #a() { return 1; } static f() { return [C.prototype.constructor === C, new C().k()].join(); } k() { return [this.#m.name, this.#m.length, Object.getOwnPropertyNames(this.#m).sort().join("+")].join(); } }
var X = class { #m() { return this; } g() { var f = this.#m; return [f() === undefined, f.call(3), this.#m.call(4)].join(); } };
var out = C.f() + new X().g();`,
  ],
  [
    "beside evaluated field keys: one record per evaluation of the class, for each kind of constructor",
    `var log = "", r = [];
function t(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }
function key(v) { log += v; return v; }
class B { constructor() { this.b = 1; } }
class C { [key("a")] = this.#m(); #m() { return "m"; } static [key("s")] = C.#sm(); static #sm() { return "sm"; } [key("z")]() { return this.#m(); } }
class D extends C { [key("d")] = this.#q(); #q() { return "q" + this.a; } }
class E extends B { [key("e")] = this.#w(); #w() { return "w" + this.b; } constructor() { super(); this.f = this.#w(); } }
class F extends B { [key("g")] = 1; constructor() { super(); } }
var c = new C(), d = new D(), e = new E();
var out = [c.a, C.s, c.z(), d.d, d.z(), e.e, e.f, new F().g, log, Object.keys(e).join(".")].join();`,
  ],
  [
    "a private reference as a callee of `new`, an index and a chain of calls",
    `class C { get #K() { return function K2(a) { this.q = a; }; } go() { return new this.#K(4).q; } del() { return delete this.#K.x; } mem() { return this.#K.name + this.#K.length; } idx() { return [3][this.#one()]; } #one() { return 0; } chain() { return this.#self().#self().#one(); } #self() { return this; } }
var c = new C(); var out = String([c.go(), c.mem(), c.idx(), c.chain()].join());`,
  ],
  [
    // §13.3.7.1 steps 9 to 11: `super()` initializes what the base constructor returned; §10.2.2 step 10 returns `other`.
    "an initializer that throws leaves the methods installed before it; `return other` gives `other` none",
    `function t(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }
var keep, made, other = {};
class A { #a() {} constructor() { keep = this; } static has(o) { return #a in o; } }
class B extends A { #b() {} x = (() => { throw new RangeError("x"); })(); #c() {} static has(o) { return (#b in o) + "" + (#c in o); } }
class D extends A { #d() {} y = this.z.w; static has(o) { return #d in o; } }
class R extends A { #r() {} constructor() { super(); made = this; return other; } static has(o) { return #r in o; } }
var r = [t(() => new B()), A.has(keep), B.has(keep), t(() => new D()), D.has(keep), B.has(keep)];
r.push(new R() === other, R.has(other), R.has(made), A.has(made), A.has(other));
var out = r.join();`,
  ],
  [
    "a chain of ten derived classes: each object has the methods of its own classes",
    `class C0 { #m() { return 0; } f0() { return this.#m(); } static has(o) { return #m in o; } }
${Array.from({ length: 9 }, (_, i) => `class C${i + 1} extends C${i} { #m() { return ${i + 1}; } f${i + 1}() { return this.#m(); } static has(o) { return #m in o; } }`).join("\n")}
function t(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }
var o = new C9(), m = new C4();
var out = [${Array.from({ length: 10 }, (_, i) => `o.f${i}()`).join()}, C4.has(m), C5.has(m), t(() => o.f9.call(m))].join();`,
  ],
  [
    // #8329: the members and initializers of these classes are closures, which take the record a unit would.
    "a nested class: each evaluation's private names are its own, in methods, accessors, fields, arrows and generators",
    `function make(n) {
  return class C {
    #m(a) { return n + a; } get #x() { return n * 2; } set #x(v) { n = v; } static #s() { return n; }
    *#g() { yield n; yield this.k; } k = 7;
    go(a) { return this.#m(a); } up(v) { this.#x = v; return this.#x; } static s() { return C.#s(); }
    static has(o) { return #x in o; } gen() { var i = this.#g(); return i.next().value + i.next().value; }
  };
}
function call(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }
function derived(P) {
  class D extends P { #m() { return "m" + this.q; } y = this.#m(); constructor() { super(); this.z = this.#m(); } }
  class E extends P { #m() { return this.q; } y = () => this.#m(); }
  class B { constructor(o) { return o; } }
  class S extends B { #m() {} }
  var d = new D(), o = {}; new S(o);
  return [d.y, d.z, new E().y(), call(() => new S(o))].join();
}
class P { q = 3; }
class O {
  #p() { return "p"; }
  go() {
    var self = this;
    class I { #q() { return "q"; } g = self.#p() + "g"; r() { return self.#p() + this.#q(); } }
    var i = new I(); return i.r() + i.g;
  }
}
var A = make(1), B = make(5), a = new A(), b = new B();
var out = [a.go(1), b.go(1), A.s(), B.s(), A.has(a), A.has(b), a.up(4), B.s(), b.gen(), derived(P), new O().go(),
  call(() => a.go.call(b)), call(() => a.go.call(a, 2))].join();`,
  ],
])("%s", async (_label, body) => agreesWithNode(body, true, runnerOptions()), SLOW);

// §7.3.29 step 2: the element goes into O.[[PrivateElements]], whatever kind of object O is. In a fresh realm: the
// program changes built-in objects.
it.each([
  [
    "ordinary object, array, function, constructor and proxy",
    `{}, Object.create(null), Object.freeze({}), Object.preventExtensions({}), Object.prototype, [1], d, function () {},
    () => 1, class {}, g, Array, Math.max, d.bind(null), Function.prototype, globalThis, new Proxy({}, {}), new Proxy(d, {})`,
  ],
  [
    "wrapper, collection, buffer, promise, namespace and iterator",
    `new Boolean(true), new Number(1), new String("ab"), new Date(0), /a/, new Error("x"), new Map(), new Set(),
    new WeakMap(), new WeakSet(), new Uint8Array(1), new ArrayBuffer(1), new DataView(new ArrayBuffer(1)),
    Promise.resolve(1), Math, JSON, g(), (function () { return arguments; })(1), [1][Symbol.iterator](), new Map().entries()`,
  ],
])(
  "every %s can be given private methods, once",
  (_label, kinds) =>
    agreesWithNode(
      `function P(o) { return o; }
class C extends P { #m() { return 7; } static call(o) { return o.#m(); } static has(o) { return #m in o; } }
function t(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }
function d() {}
function* g() {}
var kinds = [${kinds}];
var before = "", first = "", given = "", twice = "";
for (var i = 0; i < kinds.length; i++) {
  before += C.has(kinds[i]) ? 1 : 0;
  first += new C(kinds[i]) === kinds[i] ? 1 : 0;
}
for (var j = 0; j < kinds.length; j++) {
  given += C.has(kinds[j]) ? C.call(kinds[j]) : "-";
  twice += t(() => new C(kinds[j])) === "TypeError" ? 1 : 0;
}
var out = [kinds.length, before, first, given, twice, C.has({}), C.has([1])].join();`,
      false,
      runnerOptions(),
      freshRealmOut,
    ),
  SLOW,
);

// (#8364, #8386) An async private method answers a promise, an async private generator its object; both read the class's
// private names, also after they were suspended.
it(
  "async private methods and generators, instance, static and in a function's class",
  async () =>
    printsAsNode(`class C {
  #v = 2; static #s = 5;
  async #m(a) { this.#v++; var x = await a; return this.#v + x; }
  static async #sm(a) { return (await a) + C.#s; }
  async *#g(a) { this.#v = 7; yield this.#v; yield a; }
  static async *#sg() { yield await C.#s; }
  run() { return this.#m(3); }
  gen() { return this.#g(9); }
  static run() { return C.#sm(Promise.resolve(1)); }
  static gen() { return this.#sg(); }
  names() { return [this.#m.name, this.#m.length, this.#g.name, C.#sm.name, "prototype" in this.#m, "prototype" in this.#g].join(); }
  static other(o) { try { return o.#m(); } catch (e) { return e.name; } }
  write() { try { this.#m = 1; } catch (e) { return e.name; } }
}
function f(k) { return new (class { async #m() { await 0; return k; } async *#g() { yield k + 1; } a() { return this.#m(); } b() { return this.#g().next(); } })(); }
print(new C().names()); print(C.other({})); print(new C().write());
new C().run().then((v) => print("m " + v)); C.run().then((v) => print("sm " + v));
var g = new C().gen();
g.next().then((a) => print("g " + a.value)); g.next().then((a) => print("g " + a.value)); g.next().then((a) => print("g " + a.done));
C.gen().next().then((a) => print("sg " + a.value));
f(3).a().then((v) => print("fm " + v)); f(4).b().then((a) => print("fg " + a.value));
print("sync");`),
  SLOW,
);

it.each([
  // (#8386) The rules of a public async method hold for a private one.
  ["a `yield*` of an async private generator", "class C { async *#g() { yield* []; } }\nnew C();", "has a `yield*`"],
  ["an async private method's pattern", "class C { async #m({ a }) {} }\nnew C();", "parameter binding can throw"],
  [
    "a private name in a computed key",
    "class C { #m() {} static [#m in {}] = 1; }",
    "has a private name in a computed key",
  ],
  [
    "a logical assignment",
    "class C { get #a() { return 1; } f() { this.#a ||= 5; } }",
    "logical assignment to a private name",
  ],
  ["an optional chain", "class C { #m() {} static f(o) { return o?.#m(); } }", "optional chain cannot contain private"],
  // §13.10: a private name is an operand of `in` only.
  ["a private name as a value", "class C { #m() {} f() { return #m; } }", "'#m' is only valid after a '.'"],
  ["a private name before a `.`", "class C { #m() {} f() { return 1; #m.x; } }", "'#m' is only valid after a '.'"],
  ["a private name after `+`", "class C { #m() {} f(o) { return 1 + #m in o; } }", "'#m' is only valid after a '.'"],
])(
  "refuses %s at select",
  async (_label, source, detail) => expect(await refusal(source, runnerOptions())).toContain(detail),
  SLOW,
);

// Overload signatures are TypeScript, which Node does not run.
it(
  "an overload signature declares no second private name",
  async () => {
    const source = `class C { #m(a: number): void; #m(a: any) { out = String(a); } run() { this.#m(3); } }
var out = ""; new C().run(); if (out !== "3") throw 1;`;
    const result = await compileAfterRpc(source, { ...runnerOptions(), fileName: "test.ts" });
    expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
    const { instance } = instantiatePreparedArtifact(result);
    expect(() => (instance.exports.__module_init as () => void)()).not.toThrow();
  },
  SLOW,
);
