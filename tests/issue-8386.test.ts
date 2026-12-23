// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8386 — on the Prepared path an async generator is a coroutine behind an object of its own, with a queue of requests.
// Each program prints through `print`; node runs the same source and prints once its microtasks have run. `ticks` numbers
// the microtask each line falls in, so a missing or an extra await changes the output.
import { afterEach, expect, it, vi } from "vitest";
import { REALM_BRAND } from "../src/runtime/contracts/native-realm-catalog.js";
import { refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { preparedLines, printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;
const TICKS = `var tick = 0;
function ticks(n) { if (n) Promise.resolve().then(function () { tick++; ticks(n - 1); }); }
function on(name, promise) {
  promise.then(
    function (r) { print(tick + " " + name + " " + (typeof r === "object" ? r.value + ":" + r.done : r)); },
    function (e) { print(tick + " " + name + " threw " + (e && e.name ? e.name : e)); });
}
`;
const agrees = (what: string, program: string) => it(what, async () => printsAsNode(TICKS + program), SLOW);

agrees(
  "`yield` awaits its operand: a promise yields its value, a rejection is thrown at the `yield`",
  `var thenable = {};
thenable.then = function (r) { r("thenable"); };
async function* g() {
  yield Promise.resolve("settled");
  try { yield Promise.reject("rejected"); } catch (e) { print(tick + " caught " + e); yield "after"; }
  yield;
  yield Promise.reject("last");
}
async function* t() { yield thenable; }
var i = g();
on("a", i.next()); on("b", i.next()); on("c", i.next()); on("d", i.next()); on("e", i.next()); on("t", t().next());
ticks(30);`,
);

agrees(
  "`return` in the body awaits its operand, `return undefined` too, a bare `return` not",
  `async function* p() { return Promise.resolve("v"); }
async function* r() { try { return Promise.reject("no"); } catch (e) { return "caught " + e; } }
async function* u() { return undefined; }
async function* b() { return; }
async function* nested(x) { if (x) return undefined; yield 1; }
on("p", p().next()); on("r", r().next()); on("u", u().next()); on("b", b().next()); on("n", nested(1).next());
ticks(20);`,
);

agrees(
  "`return(v)` awaits `v` before the suspended body resumes, and a rejection is thrown there",
  `async function* g(name) {
  try { yield 1; } catch (e) { print(tick + " " + name + " catches " + e); yield "c"; }
  finally { print(tick + " " + name + " finally"); }
}
function run(name, value) { var i = g(name); on(name + "1", i.next()); on(name + "2", i.return(value)); on(name + "3", i.next()); }
run("value", 5);
run("promise", new Promise(function (r) { Promise.resolve().then(function () {}).then(function () { r("late"); }); }));
run("rejected", Promise.reject("rej"));
var broken = Promise.resolve(1);
Object.defineProperty(broken, "constructor", { get: function () { throw new RangeError("ctor"); } });
run("broken", broken);
ticks(30);`,
);

agrees(
  "`return(v)` and `throw(e)` on a generator that has not started or is done settle without the body",
  `async function* g() { print("never"); yield 1; }
async function* once() { }
var a = g(); on("a1", a.return(Promise.resolve("v"))); on("a2", a.next());
var b = g(); on("b1", b.return(Promise.reject("rej"))); on("b2", b.next("x"));
var c = g(); on("c1", c.throw(new TypeError("t"))); on("c2", c.next());
var d = once(); on("d1", d.next()); on("d2", d.return(Promise.resolve("late"))); on("d3", d.throw("e")); on("d4", d.next());
ticks(20);`,
);

agrees(
  "an `await` is not a step: it answers no request, before, between and after the yields and at the end",
  `async function* g() {
  print("start " + (await "w"));
  var x = yield (await Promise.resolve(1)) + 1;
  await null;
  print("got " + x + " " + (await x));
  try { await Promise.reject("inner"); } catch (e) { yield e; } finally { await 0; print("finally"); }
  return await "end";
}
async function* only() { await 1; await 2; }
var i = g();
on("a", i.next("dropped")); on("b", i.next("sent")); on("c", i.next()); on("d", i.next());
on("e", only().next());
ticks(40);`,
);

agrees(
  "requests queue while the body runs and are answered in order, also those made from the body",
  `var i;
async function* g() { on("inner", i.next("from the body")); print("sent " + (yield 1)); print("sent " + (yield 2)); throw "end"; }
i = g();
on("a", i.next()); on("b", i.next("b")); on("c", i.throw("c")); on("d", i.return("d"));
Promise.resolve().then(function () { on("late", i.next()); });
ticks(30);`,
);

agrees(
  "its object has its own brand: a wrong receiver rejects, and neither kind of generator takes the other's",
  `async function* g() { yield 1; }
function* s() { yield 1; }
var P = Object.getPrototypeOf(g.prototype), S = Object.getPrototypeOf(s.prototype);
on("undefined", P.next.call(undefined, 1)); on("object", P.return.call({}, 1)); on("function", P.throw.call(g, 1));
on("prototype", g.prototype.next()); on("sync", P.next.call(s()));
try { S.next.call(g()); print("no throw"); } catch (e) { print(e.name); }
var i = g();
print(Object.getPrototypeOf(i) === g.prototype); print(i !== g());
print(Object.prototype.toString.call(i) + Object.prototype.toString.call(g));
print(i.next() instanceof Promise);
g.prototype = null; print(Object.getPrototypeOf(g()) === P);
var own = { tag: "own" }; g.prototype = own; print(Object.getPrototypeOf(g()).tag);
ticks(12);`,
);

agrees(
  "its function object: the family's intrinsics, `prototype` and no [[Construct]]",
  `async function* g(a, b) {}
var F = Object.getPrototypeOf(g), P = F.prototype, I = Object.getPrototypeOf(P);
print(P === Object.getPrototypeOf(g.prototype)); print(P.constructor === F); print(F !== Function.prototype);
print(F[Symbol.toStringTag] + P[Symbol.toStringTag] + g.name + g.length);
print(P.next.length + P.return.name + P.throw.length); print(Object.getPrototypeOf(I) === Object.prototype);
print(I[Symbol.asyncIterator].name + I[Symbol.asyncIterator].length);
var i = g(); print(i[Symbol.asyncIterator]() === i); print(typeof i[Symbol.iterator]);
var d = Object.getOwnPropertyDescriptor(g, "prototype"); print(d.writable + " " + d.enumerable + " " + d.configurable);
print(g.prototype.hasOwnProperty("constructor"));
try { new g(); print("constructed"); } catch (e) { print(e.name); }`,
);

agrees(
  "an object of the generator is an instance of it",
  `async function* g() {}
async function* h() {}
print(g() instanceof g); print(g() instanceof h); print(g() instanceof Object);`,
);

agrees(
  "declarations, expressions, object and class methods bind their parameters at the call",
  `async function* d([a, b] = [1, 2], { c } = {}) { yield a + b; yield c; yield arguments.length; }
var i = d([3, 4], { c: 5 }); on("d1", i.next()); on("d2", i.next()); on("d3", i.next());
try { d(null); print("no throw"); } catch (e) { print(e.name); }
var named = async function* self() { yield typeof self; }; on("named", named().next());
var o = { k: "k", async *m(x = 3) { yield this.k + x; }, async *["a" + "b"]() { yield "computed"; } };
on("m", o.m().next()); on("ab", o.ab().next());
class C { constructor() { this.k = "c"; } async *m(x) { yield this.k; yield x; } static async *s() { yield this === C; } }
var j = new C().m(8); on("cm1", j.next()); on("cm2", j.next()); on("cs", C.s().next());
ticks(20);`,
);

agrees(
  "a nested declaration is hoisted and closes over its scope, and a rest parameter ends the parameters",
  `function f(x) { var i = g(2, 3, 4); async function* g(y, ...r) { yield x + y; yield r.length; } return i; }
var i = f(1); on("a", i.next()); on("b", i.next()); on("c", i.next());
var e = async function* (...[a, b]) { yield a; yield b; };
var j = e("d", "e"); on("d", j.next()); on("e", j.next());
ticks(20);`,
);

// The program calls the generator while its answer is read: a `then` getter on Object.prototype runs `reenter` once.
const reentrant = (body: string, reenter: string, rest = "") => `${TICKS}var never = new Promise(function () {});
var reads = 0, i;
Object.defineProperty(Object.prototype, "then", { configurable: true, get: function () {
  if ("done" in this && reads++ === 0) { ${reenter} }
  return undefined; } });
function clean(k) { Promise.resolve().then(function () { if (k) clean(k - 1); else delete Object.prototype.then; }); }
clean(40); ticks(30);
async function* g() { ${body} }
i = g(); on("outer", i.next()); ${rest}`;

it.each([
  ["the body stops at an await", reentrant(`yield 1; print("resumed"); await never;`, `on("inner", i.next());`)],
  ["the body yields again", reentrant(`yield 1; print("resumed"); yield 2;`, `on("inner", i.next());`)],
  [
    "two calls, behind a request that waits already",
    reentrant(`yield 1; yield 2; yield 3;`, `on("a", i.next()); on("b", i.next());`, `on("queued", i.next());`),
  ],
])("a call made while a `yield` answers waits in the queue: %s", async (_what, program) => printsAsNode(program), SLOW);

// §27.6.3.8 fulfils the outer promise before it takes the queued request; V8 runs the request inside the getter.
it(
  "a `return` made while a `yield` answers waits in the queue, by the specification's order",
  async () => {
    const program = reentrant(`try { yield 1; } finally { print(tick + " finally"); }`, `on("inner", i.return("R"));`);
    const lines = (await preparedLines(program)).map((line) => line.replace(/^\d+ /, ""));
    expect(lines).toEqual(["outer 1:false", "finally", "inner R:true"]);
  },
  SLOW,
);

agrees(
  "a class's async generator method holds a sync generator that delegates",
  `class C { async *m() { yield (function* () { yield* [3, 4]; })().next().value; yield "end"; } }
var i = new C().m(); on("a", i.next()); on("b", i.next()); ticks(10);`,
);

it.each([
  ["yield* in a declaration", "async function* g() { yield* [1]; } g();", "yield* in an async generator"],
  [
    "yield* in a class method",
    "class C { async *m() { yield* [1]; } } new C().m();",
    "has a `yield*` in an async generator",
  ],
  [
    "yield* in a generator nested in a class method",
    "class C { m() { return async function* () { yield* [1]; }; } } new C().m();",
    "has a `yield*` in an async generator",
  ],
  [
    "for await in a class method",
    "class C { async *m(p) { for await (var x of p) yield x; } } new C().m([]);",
    "has a `for await`",
  ],
  ["for await", "async function* g(p) { for await (var x of p) yield x; } g([]);", "for await"],
])(
  "refuses %s by name: the async protocol is not the sync one",
  async (_what, program, text) => {
    expect(await refusal(program, runnerOptions())).toContain(text);
  },
  SLOW,
);

it("no two brands of the realm's objects share a bit, so no object passes for another kind", () => {
  const brands = Object.values(REALM_BRAND);
  expect(brands.reduce((all, brand) => all | brand, 0)).toBe(brands.reduce((sum, brand) => sum + brand, 0));
});
