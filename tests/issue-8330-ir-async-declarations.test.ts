// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8330 — an async function declaration on the Prepared path: a unit of its own whose entry binds and whose body is
// #8333's coroutine, with the declaration's module home as its function object. Each program prints through `print`;
// node runs the same source, and the lines (so the order of the jobs) must agree. A sync declaration whose inferred
// result is a Promise is a function value too: only a host export presents a Promise slot.
import { afterEach, expect, it, vi } from "vitest";
import { abortBodies, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;

it(
  "a call by name or through the value answers a promise; the declaration is hoisted and is its own name's value",
  async () =>
    printsAsNode(`early(1).then(function (v) { print("early " + v); });
async function early(a) { print("entry runs at the call"); return a; }
async function add(a, b) { var x = await a; return x + (await b); }
async function own() { return own === ownValue; }
var ownValue = own, value = add;
print(early(1) instanceof Promise);
print(typeof early + " " + early.name + " " + early.length + " " + add.length);
value(Promise.resolve(2), 3).then(function (v) { print("sum " + v); });
own().then(function (v) { print(v); });
print("sync");`),
  SLOW,
);

it(
  "await in try and finally with return, a returned thenable, a rejection caught and uncaught, and the job order",
  async () =>
    printsAsNode(`var log = [];
async function fin() { try { await null; return "t"; } finally { log.push("fin"); } }
async function thenable() { return { then: function (r) { log.push("then called"); r("th"); } }; }
async function order() { log.push("o1"); await Promise.resolve(); log.push("o2"); await undefined; log.push("o3"); }
async function thrower() { await 1; throw new Error("boom"); }
async function caught() { try { await thrower(); } catch (e) { return "caught " + e.message; } }
fin().then(function (x) { log.push("fin=" + x); });
thenable().then(function (x) { log.push("thenable=" + x); });
order();
Promise.resolve().then(function () { log.push("p1"); }).then(function () { log.push("p2"); }).then(function () { log.push("p3"); });
thrower().then(null, function (e) { log.push("rejected " + e.message); });
caught().then(function (x) { log.push(x); });
log.push("sync");
print("sync");
var done = Promise.resolve();
for (var j = 0; j < 8; j++) done = done.then(function () {});
done.then(function () { print(log.join("|")); });`),
  SLOW,
);

it(
  "a sync declaration whose inferred result is a Promise is called and read as any function",
  async () =>
    printsAsNode(`function outer() { return Promise.resolve(1); }
function twice(n) { return outer().then(function (v) { return v + n; }); }
outer().then(function (v) { print("outer " + v); });
twice(4).then(function (v) { print("twice " + v); });
print(typeof outer + " " + (outer() instanceof Promise));`),
  SLOW,
);

it(
  "an async declaration whose parameter binding can throw refuses by name: its call is the abort",
  async () => {
    expect(await abortBodies(`async function f(a = 2) { return a; }\nvar out = typeof f;`, runnerOptions())).toEqual([
      "f: ir/from-ast: an async function whose parameter binding can throw must reject its promise (f)",
    ]);
  },
  SLOW,
);

it(
  "an async declaration whose binding is written runs through the value it had, on whichever function it names",
  async () =>
    printsAsNode(`async function f(n) { return n < 2 ? "f" + n : await f(n - 2); }
function other(n) { return "other " + n; }
var g = f;
f = other;
g(1).then(function (v) { print(v); });
g(4).then(function (v) { print(v); });
print(f(3));`),
  SLOW,
);

it(
  "a rest parameter (#8383) binds at the call, in a declaration, a nested one and an expression",
  async () =>
    printsAsNode(`async function f(a, ...r) { await null; return a + ":" + r.join() + ":" + f.length; }
var g = async (...r) => { await null; return r.length; };
function outer() { async function h(...r) { r.push(await 9); return r.join(); } return h(7, 8); }
f(1, 2, 3).then(print); f(1).then(print); g(4, 5).then(print); outer().then(print);`),
  SLOW,
);

it.each([
  "async function* g() {} print(typeof g.prototype);",
  "function* sg() {} async function* g() { yield 1; } g.prototype = sg.prototype; print(g().next().value);",
])(
  "an async generator declaration is refused, not run as a sync generator: %s",
  async (source) => {
    expect(await refusal(source, runnerOptions())).toContain(
      "complete synchronous numeric or Boolean function declarations are required",
    );
  },
  SLOW,
);
