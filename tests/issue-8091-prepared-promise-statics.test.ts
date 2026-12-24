// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8091 — on the Prepared path %Promise%'s statics `resolve`, `reject`, `all`, `allSettled` and `race` run over
// NewPromiseCapability of their `this`: %Promise%'s in place, any other constructor's through its [[Construct]] with
// the GetCapabilitiesExecutor function. The printed lines agree with node once the jobs have run; an iterable the realm
// does not iterate is the run-time abort by name. Each compile takes seconds, so the sub-checks are batched.
import { afterEach, it, vi } from "vitest";
import { abortsAtRunTime, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;

it(
  "resolve and reject: PromiseResolve's identity, thenables, a non-object this, another constructor's capability",
  async () =>
    printsAsNode(`var p = Promise.resolve(1);
print(Promise.resolve(p) === p);
Promise.resolve({ then: function (f) { print("thenable job"); f("t"); } }).then(function (v) { print("thenable " + v); });
Promise.resolve(2).then(function (v) { print("resolved " + v); });
Promise.reject(3).then(null, function (e) { print("rejected " + e); });
try { Promise.resolve.call(1, 2); } catch (e) { print("resolve this " + (e instanceof TypeError)); }
try { Promise.reject.call(undefined, 2); } catch (e) { print("reject this " + (e instanceof TypeError)); }
function C(executor) { print("C " + executor.length); executor(function (v) { print("C resolve " + v); }, function (e) { print("C reject " + e); }); }
print(Promise.resolve.call(C, 4) instanceof C);
Promise.reject.call(C, 5);
print(Promise.resolve.call(C, p) === p);
p.constructor = C;
print(Promise.resolve.call(C, p) === p);
print([Promise.resolve.length, Promise.all.name, Promise.allSettled.length, Promise.race.name].join());`),
  SLOW,
);

it(
  "all, allSettled and race: their order, values, rejections and an argument that is not iterable",
  async () =>
    printsAsNode(`var log = [];
var late;
Promise.all([1, Promise.resolve(2), { then: function (f) { f(3); } }, new Promise(function (f) { late = f; })]).then(function (v) {
  print("all " + v.join("|") + " " + Array.isArray(v) + " " + v.length);
});
late(4);
Promise.all([]).then(function (v) { print("empty " + v.length); });
Promise.all([1, Promise.reject("no"), 3]).then(null, function (e) { print("all rejected " + e); });
Promise.allSettled([Promise.reject("r"), 6]).then(function (v) {
  print("settled " + v[0].status + " " + v[0].reason + " " + v[1].status + " " + v[1].value + " " + Object.keys(v[0]).join());
});
Promise.race([new Promise(function () {}), Promise.resolve("first"), Promise.resolve("second")]).then(function (v) { print("race " + v); });
Promise.race([]).then(function () { print("never"); });
Promise.all(undefined).then(null, function (e) { print("undefined " + (e instanceof TypeError)); });
Promise.race(null).then(null, function (e) { print("null " + (e instanceof TypeError)); });
print("sync");`),
  SLOW,
);

it(
  "the combinators over another constructor: its resolve, the element functions, the executor's TypeErrors",
  async () =>
    printsAsNode(`var calls = [];
var element;
function C(executor) {
  executor(function (v) { print("resolved with " + v.join("|")); }, function (e) { print("rejected with " + e); });
}
C.resolve = function (v) {
  calls.push(v);
  return { then: function (onFulfilled, onRejected) {
    element = onFulfilled;
    onFulfilled(v * 10);
    onFulfilled(v * 100);
  } };
};
Promise.all.call(C, [1, 2]);
print(calls.join());
print(element.length + " " + element.name.length + " " + (Object.getPrototypeOf(element) === Function.prototype));
try { new element(); } catch (e) { print("element new " + (e instanceof TypeError)); }
function D(executor) { executor(function () {}, function (e) { print("D rejected " + (e instanceof TypeError)); }); }
D.resolve = 1;
Promise.all.call(D, [1]);
function E(executor) { executor(function () {}, function (e) { print("E rejected " + e); }); }
E.resolve = function () { throw "resolve threw"; };
Promise.race.call(E, [1]);
function Twice(executor) { executor(undefined, function () {}); executor(function () {}, function () {}); }
try { Promise.all.call(Twice, []); } catch (e) { print("twice " + (e instanceof TypeError)); }
function Missing(executor) { executor(function () {}); }
try { Promise.reject.call(Missing, 1); } catch (e) { print("missing " + (e instanceof TypeError)); }
try { Promise.all.call(function () { throw "ctor"; }, []); } catch (e) { print("ctor " + e); }
try { Promise.race.call(1, []); } catch (e) { print("non-ctor " + (e instanceof TypeError)); }
function P(executor) { executor(function () {}, function (e) { print("primitive rejected " + (e instanceof TypeError)); }); }
P.resolve = function (v) { return v; };
Promise.race.call(P, [7, "s", true]);`),
  SLOW,
);

it(
  "a string typed as one iterates in a direct call",
  async () =>
    printsAsNode(`Promise.all("ab").then(function (v) { print(v.length + v[0] + v[1]); });
Promise.race("ab").then(function (v) { print(v); });`),
  SLOW,
);

it(
  "a string by a spelling the source walk does not read is the run-time abort by name (#8586)",
  async () => {
    await abortsAtRunTime(`var p = Promise["all"]("ab");`, runnerOptions(), "Promise.all over a string");
  },
  SLOW,
);
