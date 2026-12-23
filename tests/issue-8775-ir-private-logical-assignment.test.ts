// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8775 — a logical assignment to a private name on the standalone Prepared path (§13.15.2): the reference is resolved
// once, its brand is checked by the read, and nothing is written where the operator stops at the old value.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;

it.each([
  [
    "the three operators on fields: short circuit, values, names, a generator",
    `var r = [];
class F {
  #a = 0; #b = 1; #c = null; #d = 5; #e = ""; #f; #g = 0n; static #s = 0;
  ops() { return [this.#a ||= 2, this.#b ||= r.push("no"), this.#b &&= 7, this.#c ??= 3, this.#d ??= r.push("no"),
    this.#a, this.#b, this.#c, this.#d].join(); }
  kinds() { return [this.#e ||= "s", String(this.#g ||= 3n), typeof (this.#e &&= {})].join(); }
  name(k) { this.#f ||= function () { return k; }; return this.#f.name + "|" + this.#f(); }
  *gen() { this.#a = 0; this.#a ||= yield 1; yield this.#a; }
  static st = (F.#s ||= 3); static again() { return (F.#s &&= 4) + F.#s; }
}
r.push(new F().ops(), new F().kinds(), new F().name(4), F.st, F.again());
var g = new F().gen(); g.next(); r.push(g.next(9).value);
var out = r.join();`,
  ],
  [
    // §13.15.2: the left side is evaluated, then read; the right side and the write only where the operator goes on.
    "receiver, read, short circuit, right side, write: in that order and each once",
    `var r = [];
class C {
  get #x() { r.push("get"); return this.v; } set #x(v) { r.push("set" + v); this.v = v; }
  constructor(v) { this.v = v; }
  static or(o) { return (r.push("base"), o).#x ||= (r.push("right"), 4); }
  static and(o) { return (r.push("base"), o).#x &&= (r.push("right"), 5); }
  static nullish(o) { return (r.push("base"), o).#x ??= (r.push("right"), 6); }
}
for (var f of [C.or, C.and, C.nullish]) for (var v of [0, 1, null]) { var c = new C(v); r.push("=" + f(c) + "/" + c.v + ";"); }
var out = r.join(" ");`,
  ],
  [
    // §7.3.30 PrivateGet and §7.3.31 PrivateSet: a missing getter fails the read, a missing setter or a method the write.
    "an accessor without setter or getter and a method throw where they are read or written, not on a short circuit",
    `var r = [];
function t(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }
class C {
  get #zero() { return 0; } get #one() { return 1; } set #only(v) { r.push("set"); } #m() {}
  run() {
    return [t(() => (this.#zero ||= r.push("r1"))), t(() => (this.#one ||= r.push("r2"))), t(() => (this.#one &&= 2)),
      t(() => (this.#zero ??= 3)), t(() => (this.#only ||= r.push("r3"))), t(() => (this.#only ??= r.push("r4"))),
      t(() => (this.#m &&= r.push("r5"))), t(() => typeof (this.#m ||= r.push("r6")))].join();
  }
}
r.push(new C().run());
var out = r.join(" ");`,
  ],
  [
    "a wrong receiver throws at the read: the right side does not run",
    `var r = [], n = 0;
function t(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }
class C { #a = 0; #m() {} static a(o) { return (n++, o).#a ||= r.push("no"); } static m(o) { return o.#m ??= r.push("no"); } }
for (var o of [{}, null, undefined, 1, Object.create(new C()), C]) r.push(t(() => C.a(o)), t(() => C.m(o)));
r.push(n, C.a(new C()));
var out = r.join();`,
  ],
])("%s", async (_label, source) => agreesWithNode(source, true, runnerOptions()), SLOW);
