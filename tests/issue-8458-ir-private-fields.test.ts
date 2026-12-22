// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8458 — private fields on the standalone Prepared path. A realm collection per field, in the class's record, maps an
// object to the field's value: nothing the program can reach. The initializer unit of the placement adds the fields in
// order with the public ones. Each compile takes seconds, so the sub-checks are batched.
import { afterEach, expect, it, vi } from "vitest";
import type { IrInstr, IrValueId } from "../src/ir/nodes.js";
import { legalizeFreshOrdinaryRecordWrites } from "../src/ir/program/dynamic-fresh-ordinary-record.js";
import { agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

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
    "a frozen object and a Proxy take a private field, without a trap",
    `var traps = 0, r = [];
class B { constructor(o) { return o; } }
class C extends B { #x = 2; static g(o) { return o.#x; } static s(o) { o.#x = 5; return o.#x; } }
var frozen = Object.freeze({});
new C(frozen);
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
])("%s", async (_label, body) => agreesWithNode(body, true, runnerOptions()), SLOW);

it("refuses a private name in a field's computed key at select", async () => {
  const source = "class C { static #m = 1; static [#m in {}] = 1; }";
  expect(await refusal(source, runnerOptions())).toContain("has a private name in a computed key");
});

it("legalizes a run longer than an argument list may be, as thousands of fields make", () => {
  const lowered: IrInstr[] = new Array(300_000).fill({ kind: "const" });
  const fresh = () => 0 as IrValueId;
  expect(legalizeFreshOrdinaryRecordWrites([], new Map(), fresh, () => lowered)).toHaveLength(lowered.length);
});
