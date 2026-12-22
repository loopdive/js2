// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8364 — on the Prepared path a class's async method is a unit of its own that ends in a coroutine's start (#8333).
// Each program prints through `print`; node runs the same source and prints once its microtasks have run.
import { afterEach, expect, it, vi } from "vitest";
import { refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;

it(
  "an instance, a static, a computed and a class expression's async method answer a promise, in job order",
  async () =>
    printsAsNode(`class C {
  constructor(k) { this.k = k; }
  async m(a) { var x = await a; return this.k + x; }
  static async s() { return "static " + (this === C); }
  async ["comp" + "uted"]() { await 1; await 2; return "computed"; }
  async fail() { await 1; throw "boom"; }
  async empty() {}
}
var c = new C("k");
var p = c.m("v");
print(p instanceof Promise);
p.then(function (v) { print(v); });
C.s().then(function (v) { print(v); });
c.computed().then(function (v) { print(v); });
c.fail().then(null, function (e) { print("rejected " + e); });
c.empty().then(function (v) { print("empty " + v); });
var D = class { async m(a, b) { try { await Promise.reject(a); } catch (e) { return e + b; } } };
new D().m("x", "y").then(function (v) { print(v); });
print("sync");`),
  SLOW,
);

it(
  "its function object is a method's: length, name, attributes, no prototype and no [[Construct]]",
  async () =>
    printsAsNode(`class C { async m(a, b) {} static async s() {} }
var has = Object.prototype.hasOwnProperty;
print(C.prototype.m.length + " " + C.prototype.m.name + " " + has.call(C.prototype.m, "prototype"));
print(C.s.length + " " + C.s.name + " " + has.call(C.s, "prototype"));
var d = Object.getOwnPropertyDescriptor(C.prototype, "m");
print(d.enumerable + " " + d.writable + " " + d.configurable);
try { new C.prototype.m(); print("constructed"); } catch (e) { print(e instanceof TypeError); }
var detached = C.prototype.m;
detached().then(function (v) { print(v); });`),
  SLOW,
);

it.each([
  ["a default parameter", "async m(a = 1) {}", "has an async method whose parameter binding can throw"],
  ["a pattern parameter", "static async m({ a }) {}", "has an async method whose parameter binding can throw"],
  ["for await", "async m(xs) { for await (var x of xs) ; }", "has a `for await`"],
  ["an async generator method", "async *m() {}", "has an async generator method"],
])(
  "refuses %s at select",
  async (_what, member, text) => {
    expect(await refusal(`class C { ${member} }\nnew C();`, runnerOptions())).toContain(text);
  },
  SLOW,
);

it.each([
  "class C { async get x() { return 7; } }",
  "class C { async set x(v) {} }",
  "class C { static async get x() { return 7; } }",
  "class C { static async set x(v) {} }",
  "var o = { async get x() { return 7; } };",
  "var o = { async set x(v) {} };",
])(
  "refuses the async accessor of `%s` as an early error",
  async (program) => {
    expect(() => new Function(program)).toThrow(SyntaxError);
    expect(await refusal(program, runnerOptions())).toContain("An accessor may not be async");
  },
  SLOW,
);

it(
  "a method or accessor named get, set or async stays valid",
  async () =>
    printsAsNode(`class C {
  async get() { return "get"; }
  async set() { return "set"; }
  static async get() { return "static get"; }
  get async() { return "getter async"; }
}
class D { get() { return "plain get"; } set() { return "plain set"; } async() { return "plain async"; } }
var o = { async get() { return "o get"; }, async set() { return "o set"; }, get x() { return "o x"; } };
var c = new C();
print(c.async); print(new D().get() + new D().set() + new D().async()); print(o.x);
C.get().then(print); c.set().then(print); o.get().then(print); o.set().then(print);`),
  SLOW,
);
