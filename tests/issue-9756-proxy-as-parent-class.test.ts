// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9756) A class that extends a proxy, a function whose prototype becomes one, and `super()` of `Function` where only
// the run knows the parent.
import { expect, it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { agreesInTwoRealms, OTHER, stopOf } from "./helpers/two-realms.js";

const PRINT = `var out = ""; function print(value) { out += value + "\\n"; }\n`;

it.each([
  [
    "static members through a class that extends a proxy",
    `class base { static z() { return this.w; } static get acc() { return this.w + 1; } static set acc(v) { this.w = v; } }
var p = new Proxy(base, {});
class mid extends p { static w = 9; }
class child extends mid {}
print(child.z()); print(child.acc); child.acc = 5; print(child.w); print(mid.w); print(base.w);
print(Object.keys(child).join()); print(child.hasOwnProperty("w")); print("z" in child); print(Reflect.has(child, "nope"));
print(Object.getOwnPropertyNames(child).join());
var ks = []; for (var k in mid) ks.push(k); print(ks.join());
print(typeof child); print(child.name + mid.length); print(Reflect.getPrototypeOf(mid) === p);
print(p.isPrototypeOf(child));
try { child(); } catch (e) { print(e instanceof TypeError); }
try { child.call({}); } catch (e) { print(e instanceof TypeError); }
print(new child() instanceof base); print(new child().constructor === child);
print(JSON.stringify({ a: child })); print(child == mid); print(child === child);
Object.freeze(child); print(Object.isFrozen(child)); child.w2 = 1; print(child.w2);`,
  ],
  [
    "new.target's `prototype` is read once through a chain of parents",
    `class B { constructor(a) { this.t = new.target === N; this.a = a; } }
class C extends new Proxy(B, {}) {}
class D extends C {}
var reads = 0;
var N = new Proxy(D, { get(t, k, r) { if (k === "prototype") reads++; return Reflect.get(t, k, r); } });
var o = Reflect.construct(D, [7], N);
print([reads, o.t, o.a, o instanceof D].join());
var bound = B.bind(null, 9); bound.prototype = B.prototype;
class G extends new Proxy(new Proxy(bound, {}), {}) {}
print([new G(4).a, new G() instanceof G].join());`,
  ],
  [
    "an object that inherits from a function is not callable",
    `function F() {} F.prototype = Function.prototype; var o = new F();
function G() {} G.prototype = new Proxy(Function.prototype, {}); var q = new G();
var made = Object.create(F);
for (var v of [o, q, made]) {
  print(typeof v.call + typeof v);
  for (var run of [() => v(), () => v.call(), () => v.apply(null, []), () => v.bind(null), () => [1].map(v)])
    try { print(run()); } catch (e) { print(e instanceof TypeError); }
}
var bound = F.bind(null); Object.setPrototypeOf(bound, new Proxy(F, {})); print(bound()); print(bound.call(1));`,
  ],
  [
    "a function that inherits from a proxy with traps",
    `function fn(a, b) { return this === undefined ? "u" : typeof this + a + b; }
var log = [];
Object.setPrototypeOf(fn, new Proxy(Function.prototype, { get(t, k, r) { log.push(String(k)); return Reflect.get(t, k, r); }, set(t, k, v, r) { log.push("set " + String(k) + (r === fn)); return Reflect.set(t, k, v, r); }, has(t, k) { log.push("has " + String(k)); return Reflect.has(t, k); } }));
print(fn.call("x", 1, 2)); print(fn.apply("x", [3, 4])); print(fn.bind("x", 5)(6));
fn.q = 1; print(fn.q); fn.q = 2; print(fn.q);
print("bind" in fn); print("zz" in fn);
print([1].map(fn).join());
print(fn instanceof Function); print(fn instanceof Object);
print(log.join());
var b = fn.bind(null); print(Object.getPrototypeOf(b) === Object.getPrototypeOf(fn));
print(typeof b); print(b(7, 8));
print(String(fn).slice(0, 12)); print(fn + "" === String(fn));
print(Object.getOwnPropertyDescriptor(fn, "q").value); print(delete fn.q); print(fn.q);
var o = Object.create(fn); print(o.length); print(o instanceof Function);
new Map([[fn, 1]]).get(fn); print(new Map([[fn, 1]]).get(fn)); print(new Set([fn]).has(fn));
Object.setPrototypeOf(fn, null); print(typeof fn.call); print(fn(1, 2));`,
  ],
  [
    "`super`, `prototype` and `construct` traps, and revoked proxies",
    `function show(f) { try { print(f()); } catch (e) { print(e.name); } }
function local() {
  let C = class extends new Proxy(class { constructor(x) { this.x = x; } m() { return this.x; } static s = 4; }, { get(t, k, r) { return k === "magic" ? 42 : Reflect.get(t, k, r); } }) {};
  let c = new C(7);
  print(c.m()); print(C.magic); print(C.s); print(c instanceof C);
  const { magic, s } = C; print(magic + s);
  C.magic = 1; print(C.magic);
  return C;
}
let C = local();
class D extends C { constructor() { super(3); } n() { return super.m() + 1; } static q() { return super.magic + super.s; } }
print(new D().n()); print(D.q());
var r = Proxy.revocable(function () {}, {}); class R extends r.proxy {} ; r.revoke();
show(() => new R()); show(() => R.foo); show(() => R.name); show(() => R instanceof Function); show(() => "x" in R); show(() => { R.a = 1; });
show(() => { class E extends r.proxy {} });
show(() => { class E extends new Proxy(() => 1, {}) {} });
show(() => { class E extends new Proxy(function () {}, { get() { return 1; } }) {} });
class N extends new Proxy(function () {}, { get(t, k) { return k === "prototype" ? null : undefined; } }) {}
print(Object.getPrototypeOf(N.prototype));
class T extends new Proxy(function () {}, { construct(t, a, n) { return { who: n === T, len: a.length }; } }) { constructor() { super(1, 2, 3); this.more = 1; } }
var t = new T(); print(t.who); print(t.len); print(t.more); print(t instanceof T);
class T2 extends new Proxy(function () {}, { construct() { return 1; } }) {} show(() => new T2());`,
  ],
  [
    "chains of objects and functions that a change may close to a cycle",
    `function set(o, p) { try { Object.setPrototypeOf(o, p); return "ok"; } catch (e) { return e.name; } }
var p = new Proxy({ x: 1 }, {}); var a = {}, b = {}, c = {};
print(set(a, p)); print(set(b, a)); print(set(c, b)); print(set(a, c)); print(set(a, a)); print(set(a, p)); print(set(a, b));
print(c.x); print(set(b, { y: 2 })); print(c.x); print(c.y); print(set(a, c)); print(a.y); print(set(b, null)); print(c.y);
print(set(b, new Proxy({ z: 3 }, {}))); print(c.z); print(a.z);
print(set(b, a)); Object.preventExtensions(b); print(set(b, {})); print(set(b, Object.getPrototypeOf(b)));
function f() {} function g() {} function h() {}
print(set(f, p)); print(set(g, f)); print(set(h, g)); print(set(f, h)); print(set(f, f)); print(h.x); print(set(f, g));
print(set(g, Function.prototype)); print(h.x); print(set(f, h)); print(set(g, null)); print(h.x);
var q = new Proxy({}, { getPrototypeOf() { print("trap"); return null; } }); print(set(a, q)); print(set(c, a)); 
print(p instanceof f);`,
  ],
  [
    "classes whose prototypes change to proxies",
    `class base { constructor() { } }
class mid extends new Proxy(base, {}) { constructor() { super(); } }
class child extends mid { constructor() { super(); } }
print(1);
Object.setPrototypeOf(base.prototype, new Proxy(Object.prototype, {}));
print(2);
Object.setPrototypeOf(child.prototype, new Proxy(mid.prototype, {}));
print(3);
class root { constructor() {} static z() { return "z"; } }
var h = {};
class middle extends new Proxy(root, h) { constructor() { super(); this.k = 1; } }
class leaf extends middle { constructor() { super(); } static t() { this.called = false; super.prop; return this.called; } }
print(new leaf().k); print(leaf.z()); print(typeof leaf, typeof middle, leaf.name, middle.length);
h.get = function (t, p, r) { r.called = (r === leaf); };
print(leaf.t());
print(new middle() instanceof middle);
print(middle.zz);`,
  ],
])("agrees with node on %s", (_name, source) => agreesWithNode(PRINT + source, true, runnerOptions()), 240_000);

const EXTENDS = `function make(Base, ...args) { return new (class extends Base {
  constructor(...args) { super(...args); this.called = true; }
})(...args); }
`;

it(
  "makes a function by `super()` of a parameter that is `Function`, in a program that makes realms",
  () =>
    agreesInTwoRealms(`${EXTENDS}var made = make(Function), array = make(Array, 5, 6);
var out = [typeof made, made.called, made instanceof Function, made() === undefined, made.name, array.length, array.called].join();`),
  300_000,
);

it(
  "stops where that program passes it a text",
  async () => expect(await stopOf(`${OTHER}${EXTENDS}make(Function, String(1));`)).not.toEqual(["no stop"]),
  300_000,
);
