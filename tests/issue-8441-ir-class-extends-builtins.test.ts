// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8441 — on the standalone Prepared path `super(…)` of a class whose heritage is a realm built-in makes that
// built-in's object, whose [[Prototype]] is new.target's `prototype` (the class's, or a further subclass's): its
// internal slots, its own properties, the built-in's argument count rules and its species agree with node. `extends
// Function` (dynamic code) and `extends Proxy` (no `prototype`) stay refused at select. Each compile takes seconds, so
// the sub-checks are batched.
import { afterEach, expect, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;

it.each([
  [
    "Array: a single number is a length, any other list its elements; length stays exotic",
    `var r = [];
class A extends Array { last() { return this[this.length - 1]; } }
class B extends A {}
var e = new A(), n = new A(3), s = new A("3"), l = new B(1, 2, 3);
r.push(e.length, n.length, 0 in n, s.length, s[0], l.length, l.last(), l.join("-"));
l[5] = 6; r.push(l.length); l.length = 1; r.push(l.length, 1 in l, l.push(9), l.last());
r.push(Array.isArray(l), l instanceof B, l instanceof A, l instanceof Array, Object.getPrototypeOf(l) === B.prototype);
try { new A(-1); } catch (x) { r.push(x.constructor.name); }
var out = r.join();`,
  ],
  [
    "Error and the NativeErrors: own message, the inherited name, Object.prototype.toString",
    `var r = [];
class E extends Error { constructor(m) { super(m); this.code = 7; } }
class F extends E {}
class T extends TypeError {}
T.prototype.name = "T";
var e = new F("m"), t = new T(), u = new E(undefined);
r.push(e.message, e.name, e.code, String(e), Object.prototype.toString.call(e), String(t));
r.push(t.hasOwnProperty("message"), u.hasOwnProperty("message"), e.hasOwnProperty("message"));
r.push(e instanceof F, e instanceof Error, t instanceof TypeError, t instanceof Error, e instanceof TypeError);
try { throw new T("x"); } catch (x) { r.push(x instanceof T, x.message); }
var out = r.join();`,
  ],
  [
    "Map and Set read the adder a subclass defines, off the object linked to its prototype",
    `var r = [], log = [];
class M extends Map { set(k, v) { log.push(k); return super_set.call(this, k, v * 2); } }
var super_set = Map.prototype.set;
class S extends Set { add(v) { log.push("s" + v); return Set.prototype.add.call(this, v); } }
var m = new M([["a", 1], ["b", 2]]), s = new S([1, 1, 2]);
r.push(m.size, m.get("a"), m.get("b"), s.size, s.has(2), log.join(""), m instanceof M, m instanceof Map);
class W extends WeakMap {}
class X extends WeakSet {}
var k = {}, w = new W(), x = new X();
w.set(k, 1); x.add(k);
r.push(w.get(k), x.has(k), w instanceof W, x instanceof WeakSet, new M().size, new M(null).size);
class N extends Map {}
N.prototype.set = 1;
try { new N([]); } catch (y) { r.push(y.constructor.name); }
var out = r.join();`,
  ],
  [
    "String, Number and Boolean tell a missing argument from undefined",
    `var r = [];
class S extends String {}
class N extends Number {}
class B extends Boolean {}
r.push("[" + new S().valueOf() + "]", new S(undefined).valueOf(), new S("abc").length, new S("abc")[1]);
r.push(new N().valueOf(), new N(undefined).valueOf(), new N("4") + 1, new B().valueOf(), new B(1).valueOf());
var s = new S("x");
r.push(s instanceof S, s instanceof String, Object.prototype.toString.call(s), typeof s);
var out = r.join();`,
  ],
  [
    "Date: a time value, calendar parts with their defaults, a copied Date",
    `var r = [];
class D extends Date { twice() { return this.getTime() * 2; } }
var d = new D(5), c = new D(d), p = new D(1970, 0, 1, 0, 0, 1), u = new D(1970, undefined);
r.push(d.getTime(), d.twice(), c.getTime(), p.getSeconds(), new D(1971, 3).getMonth(), new D(1971, 3).getDate());
r.push(String(u.getTime()), d instanceof D, d instanceof Date, Object.prototype.toString.call(d));
var out = r.join();`,
  ],
  [
    "ArrayBuffer, DataView and a TypedArray keep their slots",
    `var r = [];
class B extends ArrayBuffer {}
class V extends DataView {}
class U extends Uint8Array { last() { return this[this.length - 1]; } }
var b = new B(8), v = new V(b, 2, 4), u = new U(b, 1, 3), l = new U([1, 2, 300]), n = new U(2);
v.setInt8(0, 5);
r.push(b.byteLength, v.byteLength, v.byteOffset, u.length, u[1], u.last(), l.last(), n.length, new U().length);
r.push(b instanceof B, v instanceof V, u instanceof U, u instanceof Uint8Array, ArrayBuffer.isView(u), u.buffer === b);
try { new U(-1); } catch (x) { r.push(x.constructor.name); }
try { new V({}); } catch (x) { r.push(x.constructor.name); }
var out = r.join();`,
  ],
  [
    "RegExp and Promise",
    `var r = [];
class R extends RegExp { constructor(p, f) { super(p, f); this.n = 0; } }
var x = new R("b+", "g"), y = new R();
r.push(x.source, x.flags, x.exec("abbc")[0], x.lastIndex, x.test("a"), y.source, x instanceof R, x instanceof RegExp);
class P extends Promise {}
var ran = 0, p = new P(function (resolve) { ran++; resolve(1); });
r.push(ran, p instanceof P, p instanceof Promise, Object.getPrototypeOf(p) === P.prototype);
try { new P(); } catch (e) { r.push(e.constructor.name); }
var out = r.join();`,
  ],
  [
    "this before super(…), a second super(…), statics through the heritage, an override of a built-in method",
    `var r = [];
class A extends Array {
  constructor() {
    try { this.length; } catch (e) { r.push(e.constructor.name); }
    super(1, 2);
    try { super(); } catch (e) { r.push(e.constructor.name); }
    this.push(3);
  }
  join() { return "j" + this.length; }
}
r.push(new A().join(), String(new A()), Object.getPrototypeOf(A) === Array, A.isArray([]), A.hasOwnProperty("isArray"));
class Q extends Map { constructor() {} }
try { new Q(); } catch (e) { r.push(e.constructor.name); }
class O extends Error { constructor() { super("m"); return { o: 1 }; } }
r.push(new O().o);
class Y extends Symbol {}
try { new Y(); } catch (e) { r.push(e.constructor.name); }
var out = r.join();`,
  ],
  [
    "the species of a subclass: map, filter, slice, concat, then and a TypedArray's methods construct it",
    `var r = [];
class A extends Array {}
class U extends Uint8Array {}
class P extends Promise {}
var a = new A(1, 2, 3), u = new U([1, 2, 3]), p = new P(function (f) { f(1); });
r.push(a.map(function (x) { return x * 2; }) instanceof A, a.filter(function (x) { return x > 1; }).length);
r.push(a.slice(1) instanceof A, a.concat([4]) instanceof A, a.concat([4]).length);
r.push(u.map(function (x) { return x + 1; }) instanceof U, u.subarray(1) instanceof U, u.slice(0, 2).length);
r.push(p.then(function () {}) instanceof P, P.resolve(1) instanceof P);
r.push(A.from([1, 2]) instanceof A, A.of(7).length, U.from([1]) instanceof U);
var out = r.join();`,
  ],
  [
    "a @@species the class defines, in a program that names Symbol, and instanceof a realm constructor there",
    `var r = [];
class A extends Array { static get [Symbol.species]() { return Array; } }
class N extends Array {}
Object.defineProperty(N, Symbol.species, { value: null });
class Q extends Array { static get [Symbol.species]() { return function (n) { this.c = n; }; } }
class Z extends Array { static get [Symbol.species]() { return 1; } }
var a = new A(1, 2, 3).slice(), n = new N(1, 2).slice(), q = new Q(1, 2).slice(0, 1);
r.push(a instanceof A, a instanceof Array, a.length, n instanceof N, Array.isArray(n));
r.push(Array.isArray(q), q.c, q[0], q.length);
try { new Z(1, 2).slice(); } catch (e) { r.push(e.constructor.name); }
var out = r.join();`,
  ],
  [
    "a parent passed on by a further class, and Object through a variable",
    `var r = [];
class D extends Array { constructor(n) { super(n); } }
class T extends D {}
r.push(new T(4).length, new T(2).concat([1]).length, new T(2).concat([1]) instanceof T);
var X = Object;
class K extends X { constructor() { super(); this.k = 1; } }
r.push(new K().k, new K() instanceof K);
var out = r.join();`,
  ],
  [
    "a program that begins with the class, whose heritage is then the first value of the module",
    `class D extends Date {}
var out = String(new D(5).getTime()) + (Object.getPrototypeOf(D) === Date) + (new D(5) instanceof Date);`,
  ],
  [
    "a program that begins with a parenthesized heritage",
    `class T extends (Uint8Array) {}
var out = String(new T([1, 2]).length) + T.BYTES_PER_ELEMENT + (Object.getPrototypeOf(T) === Uint8Array);`,
  ],
  [
    "species where the constructor is a built-in without one, or a class whose heritage came through a variable",
    `class M extends Map {}
class E extends Error {}
var a = [1, 2], r = [], X = Array;
class K extends X { constructor(n) { return { n: n }; } }
a.constructor = Object; r.push(a.concat([3]).length);
a.constructor = Date; r.push(a.slice(1).length);
a.constructor = E; r.push(Array.isArray(a.slice()));
a.constructor = K; r.push(a.map(function (x) { return x; }).n);
var out = r.join();`,
  ],
  [
    "new ArrayBuffer ignores options that are no object",
    `var out = "" + new ArrayBuffer(8, undefined).byteLength + new ArrayBuffer(4, 1).byteLength;`,
  ],
] as const)(
  "%s",
  async (_name, source) => {
    await agreesWithNode(source, true, runnerOptions());
  },
  SLOW,
);

it.each(["Function", "Proxy"])(
  "extends %s stays refused at select",
  async (name) => {
    const errors = await refusal(`class F extends ${name} {}\nnew F();`, runnerOptions());
    expect(errors).toContain(`extends the realm global \`${name}\``);
  },
  SLOW,
);

it(
  "super(…) of a built-in no class names as its heritage is the named abort",
  async () => {
    await abortsAtRunTime(
      "var X = Map;\nclass M extends X {}\nnew M();",
      runnerOptions(),
      "super() of a realm built-in constructor no class names as its heritage",
    );
  },
  SLOW,
);

it.each([
  ["replace", 'var out = "abc".replace(new R("b"), "x");'],
  ["split", 'var out = "abc".split(new R("b")).length;'],
])(
  "String.prototype.%s with a RegExp a class made is the named abort, not the realm's matcher",
  async (method, call) => {
    await abortsAtRunTime(
      `class R extends RegExp { exec(s) { return null; } }\n${call}`,
      runnerOptions(),
      `String.prototype.${method} on a RegExp whose prototype is not RegExp.prototype`,
    );
  },
  SLOW,
);

it(
  "a new.target other than the class: its prototype, or the named abort where that is no object",
  async () => {
    await agreesWithNode(
      `class A extends Array {}
class O extends Object {}
function F() {}
function G() {}
G.prototype = 3;
var a = Reflect.construct(A, [1, 2], F), o = Reflect.construct(O, [], G);
var out = [Object.getPrototypeOf(a) === F.prototype, a.length, a[1], Object.getPrototypeOf(o) === Object.prototype].join();`,
      true,
      runnerOptions(),
    );
    await abortsAtRunTime(
      "class M extends Map {}\nfunction G() {}\nG.prototype = 3;\nReflect.construct(M, [], G);",
      runnerOptions(),
      "super() of a realm built-in constructor whose new.target gives the new object Object.prototype",
    );
  },
  SLOW,
);
