// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8333 — on the Prepared path an async function is a coroutine over the native generator frame: its call answers a
// promise, each `await` suspends the frame, and the realm's jobs resume it. Each program prints through `print`; node
// runs the same source and prints once its microtasks have run, and the lines (so the order of the jobs) must agree.
// Each compile takes seconds, so the sub-checks are batched.
import { afterEach, expect, it, vi } from "vitest";
import { abortBodies, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";
import { realmIntrinsicSelector, realmMethodId } from "../src/runtime/contracts/native-realm-catalog.js";
import { AWAIT_FUNCTIONS } from "../src/shared/contracts/promise-members.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;

it(
  "a call answers a promise of the return value: a value, a returned thenable, an arrow's and a method's",
  async () =>
    printsAsNode(`var f = async function (a, b) { return a + b; };
var p = f(1, 2);
print(p instanceof Promise);
print(Object.getPrototypeOf(p) === Promise.prototype);
p.then(function (v) { print("value " + v); });
var thenable = { then: function (resolve) { print("then called"); resolve("adopted"); } };
(async function () { return thenable; })().then(function (v) { print("thenable " + v); });
(async () => "concise")().then(function (v) { print("arrow " + v); });
(async (x) => { return x * 2; })(21).then(function (v) { print("block arrow " + v); });
var o = { async m(x) { return this.k + x; }, k: "method " };
o.m("this").then(function (v) { print(v); });
(async function () {})().then(function (v) { print("empty " + v); });
print("sync");`),
  SLOW,
);

it(
  "await takes the specification's jobs: one for a value and for a native promise, three for a thenable",
  async () =>
    printsAsNode(`var log = [];
var tick = function (name, n) {
  var p = Promise.resolve();
  for (var i = 0; i < n; i++) p = p.then(function () {});
  p.then(function () { log.push(name); });
};
var value = async function () { await 1; log.push("await value"); };
var native = async function () { await Promise.resolve(1); log.push("await promise"); };
var thenable = async function () { await { then: function (r) { r(1); } }; log.push("await thenable"); };
var twice = async function () { await 1; await 2; log.push("await twice"); };
value(); native(); thenable(); twice();
tick("tick 1", 0); tick("tick 2", 1); tick("tick 3", 2); tick("tick 4", 3);
log.push("sync");
var done = Promise.resolve();
for (var j = 0; j < 8; j++) done = done.then(function () {});
done.then(function () { print(log.join(",")); print("end"); });`),
  SLOW,
);

it(
  "two coroutines interleave with plain reactions, and an awaited value is the await's result",
  async () =>
    printsAsNode(`var log = [];
var a = async function (name) {
  log.push(name + " start");
  var x = await name;
  log.push(x + " one");
  var y = (await Promise.resolve(x + "!")) + "?";
  log.push(y + " two");
  return y;
};
a("a").then(function (v) { log.push("a done " + v); });
Promise.resolve().then(function () { log.push("plain 1"); }).then(function () { log.push("plain 2"); });
a("b").then(function (v) { log.push("b done " + v); });
log.push("sync");
var done = Promise.resolve();
for (var j = 0; j < 8; j++) done = done.then(function () {});
done.then(function () { print(log.join(",")); print("end"); });`),
  SLOW,
);

it(
  "a throw rejects the promise: before the first await, after it, and from a rejection the body does not catch",
  async () =>
    printsAsNode(`var report = function (name) {
  return [function (v) { print(name + " fulfilled " + v); }, function (e) { print(name + " rejected " + e); }];
};
var run = function (name, f) { var r = report(name); var p = f(); print(name + " " + (p instanceof Promise)); p.then(r[0], r[1]); };
run("sync throw", async function () { throw "early"; });
run("late throw", async function () { await 1; throw "late"; });
run("rejected await", async function () { await Promise.reject("rejection"); return "not reached"; });
run("rejected thenable", async function () { await { then: function (_, reject) { reject("thenable rejection"); } }; });
run("throwing then", async function () { await { get then() { throw "getter"; } }; });
run("returned rejection", async function () { return Promise.reject("returned"); });
print("sync");`),
  SLOW,
);

it(
  "a rejection is thrown into the frame at its await: caught, rethrown, and run through finally",
  async () =>
    printsAsNode(`var log = [];
var caught = async function () {
  try { await Promise.reject("r1"); log.push("not reached"); } catch (e) { log.push("caught " + e); }
  var v = await "after";
  return v;
};
var cleaned = async function () {
  try { await Promise.reject("r2"); } finally { log.push("finally"); }
};
var nested = async function () {
  try {
    try { await Promise.reject("r3"); } catch (e) { throw e + "!"; }
  } catch (e) { return "nested " + e; }
};
var resumed = async function () {
  var total = 0;
  for (var i = 0; i < 3; i++) { try { total += await (i === 1 ? Promise.reject(10) : i); } catch (e) { total += e; } }
  return total;
};
caught().then(function (v) { log.push("caught done " + v); });
cleaned().then(null, function (e) { log.push("cleaned rejected " + e); });
nested().then(function (v) { log.push(v); });
resumed().then(function (v) { log.push("resumed " + v); });
var done = Promise.resolve();
for (var j = 0; j < 12; j++) done = done.then(function () {});
done.then(function () { print(log.join(",")); print("end"); });`),
  SLOW,
);

it(
  "await does not read then of a native promise, and reads constructor once",
  async () =>
    printsAsNode(`var log = [];
var p = Promise.resolve("p");
var original = Promise.prototype.then;
Promise.prototype.then = function (a, b) { log.push("patched then"); return original.call(this, a, b); };
var q = Promise.resolve("q");
Object.defineProperty(q, "constructor", { get: function () { log.push("constructor"); return Promise; } });
var poisoned = Promise.resolve("x");
Object.defineProperty(poisoned, "constructor", { get: function () { throw "poisoned"; } });
var f = async function () {
  log.push(await p);
  log.push(await q);
  try { await poisoned; } catch (e) { log.push("threw " + e); }
  return "done";
};
var r = f();
Promise.prototype.then = original;
r.then(function (v) { print(log.join(",")); print(v); });`),
  SLOW,
);

it(
  "what the frame does not run yet is refused by name: a parameter binding that can throw, and for await",
  async () => {
    const bodies = await abortBodies(
      `var d = async function (a = 1) { return a; };
var p = async function ({ a }) { return a; };
var loop = async function (xs) { var s = ""; for await (var x of xs) s = s + x; return s; };
var plain = async function (a, b) { return a; };
d(); p({}); loop([]); plain();`,
      runnerOptions(),
    );
    const refused = (text: string) => bodies.filter((body) => body.includes(text));
    // A throw of the binding must reject the promise (§27.7.5.1), which an entry that binds before the frame cannot.
    expect(refused("an async function whose parameter binding can throw must reject its promise")).toHaveLength(2);
    expect(refused("for await")).toHaveLength(1);
  },
  SLOW,
);

it(
  "a call reads no prototype of the function: its frame's object is no generator a program sees",
  async () =>
    printsAsNode(`var log = [];
var f = async function (x) { var y = await x; return y + 1; };
Object.defineProperty(f, "prototype", { get: function () { log.push("read"); return undefined; } });
var o = { async m() { return 2; } };
Object.defineProperty(o.m, "prototype", { get: function () { log.push("read"); return {}; } });
f(1).then(function (v) { print(v + " " + log.length); });
o.m().then(function (v) { print(v + " " + log.length); });`),
  SLOW,
);

it(
  "only a program with an async function holds Await's closures: a promise program's module is as before",
  async () => {
    const names = async (source: string) =>
      Buffer.from((await compileAfterRpc(source, runnerOptions())).binary).toString("latin1");
    expect(await names("Promise.resolve(1).then(function (v) {});")).not.toContain("Await");
    expect(await names("var f = async function () { await 1; }; f();")).toContain("AwaitFulfilledFunctions");
  },
  SLOW,
);

it("Await's closures take selectors after every earlier one, which programs without async code encode", () => {
  const earlier = [
    realmMethodId("Date", "parse"),
    realmMethodId("ArrayBuffer", "isView"),
    realmMethodId("Symbol", "for"),
  ];
  const last = Math.max(...earlier.map(realmIntrinsicSelector));
  for (const { id } of Object.values(AWAIT_FUNCTIONS)) expect(realmIntrinsicSelector(id)).toBeGreaterThan(last);
});
