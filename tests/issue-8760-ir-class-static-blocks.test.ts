// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8760 — on the standalone Prepared path a class's static blocks run in its static initializer, in the source's order
// with its static fields (§15.7.14 step 31): `this` is the class, and each block has `var` and lexical bindings of its
// own (§15.7.11). A `super` property, a direct `eval` and a `using` in one stay refused at select. Each compile takes
// seconds, so the sub-checks are batched.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;

it.each([
  [
    "blocks and static fields run in the source's order, after every key",
    `var r = [];
class C {
  static a = r.push("a"); static { r.push("b1:" + this.a + ("c" in this)); }
  static ["k" + r.push("key")] = r.push("k"); static {} static { r.push("b2"); }
  static c = r.push("c"); static { r.push("b3" + this.c); }
}
var out = r.join();`,
  ],
  [
    "\`this\` is the class, whose name is initialized; \`new.target\` is undefined; code is strict",
    `var t = 1;
class C {
  static x = 5;
  static { this.y = this.x + 1; C.z = this === C; var self = this; this.f = () => self === this; t = new.target; }
  static { try { undeclared = 1; } catch (e) { this.e = e.name; } this.s = (function () { return this; })() === undefined; }
}
var K = class { static { this.n = this.name; } };
var out = [C.y, C.z, C.f(), t, C.e, C.s, K.n].join();`,
  ],
  [
    "each block has its own var, let and functions; an outer binding is read and written",
    `var v = "outer", n = 2, r = [];
class C {
  static { var v = 1; var w = v; v++; n = 7; r.push(v + ":" + w); }
  static { r.push(typeof w, "" + v); var v; }
  static { let k = 0; const inc = () => ++k; inc(); inc(); r.push(k); { function g() { return "g"; } r.push(g()); } }
  static { var q = 3; function f(a) { return a * q; } r.push(f(5)); var { a, ...rest } = { a: 1, b: 2 }; r.push(a, rest.b); }
}
var out = [r.join(), v, n].join("|");`,
  ],
  [
    "loops, labels, switch, try and a generator in a block",
    `var o = [];
class C {
  static { L: for (var i = 0; ; i++) { switch (i) { case 0: continue; case 2: break L; default: o.push(i); } } o.push("i" + i); }
  static { try { null.x; } catch (e) { var e = 2; o.push(e); } finally { o.push("f"); } o.push(e); }
  static { function* g() { yield 1; yield 2; } var s = 0; for (var x of g()) s += x; o.push(s); }
}
var out = o.map(String).join();`,
  ],
  [
    "a throw in a block ends the definition: later elements do not run and the binding stays uninitialized",
    `var r = [];
try { (function () { class C { static { r.push("a"); throw new RangeError("x"); } static b = r.push("b"); static { r.push("c"); } } })(); }
catch (e) { r.push(e.name + e.message); }
var out = r.join();`,
  ],
  [
    "a call by name of a script's function: from a block, an arrow, a nested function, a nested class, a static field",
    `var r = [];
function f(a, b = 2) { return a + b; }
function init(o) { o.k = 1; }
function assert(x) { if (!x) throw new Error("no"); r.push("yes"); }
class C {
  static { assert(this === C); init(this); r.push(f(1)); var g = () => f(3, 4); r.push(g()); { let z = f(5, 6); r.push(z); } }
  static { function h() { return f(7, 8); } r.push(h()); class D { static { r.push(f(9)); } static m() { return f(0); } } r.push(D.m()); }
  static x = [1, 2].map((x) => f(x)).join();
}
var out = [r, C.k, C.x].join();`,
  ],
  [
    "a name a block binds hides the one another block, a field or a closure reads from outside",
    `var r = [];
function f() {
  let a = 1, i = 9;
  class C {
    static x = () => a;
    static { a++; r.push(a, i, typeof C); }
    static { var a = "in"; r.push(a); }
    static { let a = "l"; const C = "c"; r.push(a, C); }
    static { function a() { return "fn"; } class i { static q = 1; } r.push(a(), i.q); }
    static { var { a } = { a: 7 }; for (var i = 0; i < 2; i++); r.push(a, i); }
    static { var a = 1; var g = () => a++; g(); r.push(a); }
    static { { function a() {} r.push(typeof a); } r.push(a); a = 5; }
  }
  return [C.x(), a, i];
}
var out = [f(), r].join();`,
  ],
  [
    "a reserved word is a key in a pattern",
    `var out;
class C { static { var { await: x, arguments: y, yield: z } = { await: 3, arguments: 4, yield: 5 }; out = [x, y, z].join(); } }`,
  ],
  [
    "private elements in a block",
    `class C {
  static #p = 3; #q = 4; static #m() { return this.#p * 2; }
  static { this.#p++; C.get = (c) => c.#q; this.v = this.#m() + ":" + (#q in new C()); }
}
var out = C.v + C.get(new C());`,
  ],
  [
    "nested classes, class expressions and classes of a function or a loop: one run per evaluation, over their bindings",
    `var r = [];
class A { static { r.push("a"); class B { static { r.push("b" + (this === B)); this.v = 3; } } r.push(B.v); } }
function mk(i) { return class { static { var t = i * 2; this.i = i++; this.t = () => t++; } m() { return i; } }; }
var M = mk(4), N = mk(8); M.t(); r.push(M.i, M.t(), N.i, N.t(), new N().m());
function f(a) { let n = 0; class C { static { n += a; a = 9; } m() { return n; } } return [n, a, new C().m()].join("."); }
r.push(f(3), f(4));
var a = []; for (var i = 0; i < 3; i++) { class L { static { let z = i * 2; this.g = () => z++; } } a.push(L); }
r.push(a.map((c) => c.g() + "" + c.g()).join("."));
class P { static s = 1; } class D extends P { static { this.t = this.s + 1; } constructor() { super(); this.u = 1; } }
class Unread { static { r.push("unread"); } }
r.push(D.t, new D().u);
var out = r.join();`,
  ],
])(
  "%s",
  async (_label, source) => {
    await agreesWithNode(source, true, runnerOptions());
  },
  SLOW,
);

it.each([
  ["a resource", "class C { static { { using d = null; } } }", "has a `using` declaration in a static block"],
  [
    "a super property",
    "class B {} class C extends B { static { super.x = 1; } }",
    "has a `super` reference in a static block",
  ],
  ["a direct eval", "class C { static { eval('1'); } }", "eval"],
])(
  "refuses %s in a static block at select",
  async (_label, source, detail) => expect(await refusal(source, runnerOptions())).toContain(detail),
  SLOW,
);
