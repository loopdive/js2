// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8071 — on the Prepared path a promise has its states, resolving functions, `then` and `catch`, and the realm's job
// queue runs when the script is done. Each program prints through `print` (console.log, the native stdout sink the
// test262 worker reads); node runs the same source and prints once its microtasks have run, and the lines must agree.
// Each compile takes seconds, so the sub-checks are batched.
import { afterEach, it, vi } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;

it(
  "reactions and thenable jobs run in node's order, after the script",
  async () =>
    printsAsNode(`var log = [];
var a = new Promise(function (resolve) { log.push("executor"); resolve("a"); });
var pending;
var b = new Promise(function (resolve) { pending = resolve; });
a.then(function (v) { log.push("a1 " + v); return v + "!"; }).then(function (v) { log.push("a2 " + v); });
b.then(function (v) { log.push("b " + v); });
a.then(function (v) { log.push("a3 " + v); });
pending(a);
var thenable = { then: function (resolve) { log.push("thenable"); resolve("t"); } };
new Promise(function (resolve) { resolve(thenable); }).then(function (v) { log.push("from thenable " + v); });
log.push("script");
print(log.join(","));
Promise.prototype.then.call(new Promise(function (r) { r(0); }), function () { print(log.join(",")); });`),
  SLOW,
);

it(
  "throws reject: the executor's, a handler's, a then getter's; resolving functions act once; a cycle is a TypeError",
  async () =>
    printsAsNode(`new Promise(function () { throw new Error("executor"); }).then(null, function (e) { print("1 " + e.message); });
new Promise(function (resolve) { resolve(1); throw new Error("ignored"); }).then(function (v) { print("2 " + v); });
new Promise(function (resolve, reject) { reject("r"); resolve("late"); reject("again"); }).catch(function (e) { print("3 " + e); });
new Promise(function (resolve) { resolve(1); }).then(function () { throw "h"; }).catch(function (e) { print("4 " + e); });
var poisoned = {};
Object.defineProperty(poisoned, "then", { get: function () { throw "getter"; } });
new Promise(function (resolve) { resolve(poisoned); }).catch(function (e) { print("5 " + e); });
var resolveSelf;
var p = new Promise(function (resolve) { resolveSelf = resolve; });
resolveSelf(p);
p.catch(function (e) { print("6 " + (e instanceof TypeError)); });
new Promise(function (resolve) { resolve(2); }).then(undefined, 7).then(function (v) { print("7 " + v); });
new Promise(function (_, reject) { reject(3); }).then(8).catch(function (e) { print("8 " + e); });
print("sync");`),
  SLOW,
);

it(
  "the resolving functions' shape, then and catch read as values, and the constructor's TypeErrors",
  async () =>
    printsAsNode(`var fns;
new Promise(function (resolve, reject) { fns = [resolve, reject]; });
var parts = [];
for (var i = 0; i < 2; i++) {
  var f = fns[i];
  parts.push(typeof f, f.length, f.name === "", Object.getPrototypeOf(f) === Function.prototype, f.hasOwnProperty("prototype"));
  try { new f(); } catch (e) { parts.push(e instanceof TypeError); }
}
var values = [1, {}, { then: function () {} }];
for (var j = 0; j < values.length; j++) {
  try { Promise.prototype.then.call(values[j]); } catch (e) { parts.push(e instanceof TypeError); }
}
try { Promise(function () {}); } catch (e) { parts.push(e instanceof TypeError); }
Promise.prototype.catch.call({ then: function (onFulfilled, onRejected) { parts.push(onFulfilled, typeof onRejected); } }, print);
var q = new Promise(function () {});
parts.push(q.then() instanceof Promise, q.then() !== q, Object.prototype.toString.call(q));
print(parts.join("|"));
print("end");`),
  SLOW,
);

it(
  "jobs a direct eval enqueues join the script's queue and run after the script",
  async () =>
    printsAsNode(`var p = new Promise(function (resolve) { resolve(1); });
var log = [];
var value = eval("p.then(function (v) { log.push('eval ' + v); }); 5");
p.then(function () { print(log.join(",")); });
print("sync " + value);`),
  SLOW,
);

it(
  "(#8091) then's capability is its SpeciesConstructor's: a @@species constructor, its executor's TypeErrors",
  async () =>
    printsAsNode(`var p = new Promise(function (r) { r(1); });
p.constructor = function () {};
p.then(function (v) { print("plain " + v); });
var q = new Promise(function (r) { r(2); });
var C = function (executor) { print("C " + executor.length + " " + executor.name.length); executor(function (v) { print("C resolve " + v); }, function () {}); };
q.constructor = {};
q.constructor[Symbol.species] = C;
var d = q.then(function (v) { print("q " + v); return v + 1; });
print(d instanceof C);
var bad = new Promise(function () {});
bad.constructor = 1;
try { bad.then(); } catch (e) { print("bad " + (e instanceof TypeError)); }
var twice = new Promise(function () {});
twice.constructor = {};
twice.constructor[Symbol.species] = function (executor) { executor(undefined, function () {}); executor(function () {}, function () {}); };
try { twice.then(); print("twice ok"); } catch (e) { print("twice " + e.constructor.name); }
var none = new Promise(function () {});
none.constructor = {};
none.constructor[Symbol.species] = function (executor) { };
try { none.then(); } catch (e) { print("none " + (e instanceof TypeError)); }`),
  SLOW,
);
