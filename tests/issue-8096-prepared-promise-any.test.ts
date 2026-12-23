// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8096 — on the Prepared path AggregateError is an Error constructor of the realm (length 2, its `errors` own and
// non-enumerable, IterableToList of a realm array) and Promise.any runs as the other combinators do: it resolves with
// the first fulfilment and rejects with an AggregateError of every rejection, in order. The printed lines agree with
// node once the jobs have run. Each compile takes seconds, so the sub-checks are batched.
import { afterEach, it, vi } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;

it(
  "AggregateError: its prototype chain, message, errors and the descriptors of its properties",
  async () =>
    printsAsNode(`var e = new AggregateError([1, "two"], "msg");
print(e instanceof AggregateError);
print(e instanceof Error);
print(Object.getPrototypeOf(e) === AggregateError.prototype);
print(Object.getPrototypeOf(AggregateError) === Error);
print(Object.getPrototypeOf(AggregateError.prototype) === Error.prototype);
print(e.message + " " + e.name + " " + String(e));
print(e.errors.length + " " + e.errors[1] + " " + Array.isArray(e.errors));
var d = Object.getOwnPropertyDescriptor(e, "errors");
print([d.writable, d.enumerable, d.configurable].join());
print(Object.keys(e).length);
print(AggregateError.length + " " + AggregateError.name + " [" + AggregateError.prototype.message + "]");
print(AggregateError.prototype.hasOwnProperty("errors"));
var f = AggregateError([]);
print(f.hasOwnProperty("message") + " " + f.errors.length);
try { new AggregateError(); } catch (x) { print("no errors " + (x instanceof TypeError)); }
var order = [];
try {
  new AggregateError(undefined, { toString: function () { order.push("message"); return "m"; } });
} catch (x) { order.push(x.constructor.name); }
print(order.join());`),
  SLOW,
);

it(
  "Promise.any: the first fulfilment, every rejection in order, an empty list and its element functions",
  async () =>
    printsAsNode(`var late;
Promise.any([Promise.reject(1), new Promise(function (f) { late = f; }), Promise.resolve(3)]).then(function (v) {
  print("any " + v);
});
late(2);
Promise.any([Promise.reject("a"), Promise.reject("b"), { then: function (_, r) { r("c"); } }]).then(null, function (e) {
  print("rejected " + (e instanceof AggregateError) + " " + e.errors.join("|"));
});
Promise.any([]).then(null, function (e) {
  print("empty " + (Object.getPrototypeOf(e) === AggregateError.prototype) + " " + e.errors.length);
});
Promise.any(undefined).then(null, function (e) { print("undefined " + (e instanceof TypeError)); });
var reject;
function C(executor) { executor(function () {}, function (e) { print("C reject " + e.errors.join("|")); }); }
C.resolve = function (v) { return { then: function (_, r) { reject = r; r(v); } }; };
Promise.any.call(C, [7, 8]);
reject("again");
print([Promise.any.length, Promise.any.name].join());
print("sync");`),
  SLOW,
);

it(
  "finally: onFinally without arguments, the value and reason passed through, a throw overriding, other receivers",
  async () =>
    printsAsNode(`Promise.resolve(1).finally(function () { print("finally args " + arguments.length); return 9; }).then(function (v) {
  print("kept " + v);
});
Promise.reject(2).finally(function () {}).then(null, function (e) { print("reason " + e); });
Promise.resolve(3).finally(function () { throw "over"; }).then(null, function (e) { print("override " + e); });
Promise.reject(4).finally(function () { return Promise.reject("later"); }).then(null, function (e) { print("later " + e); });
Promise.resolve(5).finally(undefined).then(function (v) { print("not callable " + v); });
var thenable = {
  then: function (f, r) {
    print("then " + typeof f + " " + (f === r) + (typeof f === "function" ? " " + f.length + " " + f.name.length : ""));
  },
};
Promise.prototype.finally.call(thenable, function () {});
Promise.prototype.finally.call(thenable, 7);
try { Promise.prototype.finally.call(1); } catch (e) { print("non-object " + (e instanceof TypeError)); }
print([Promise.prototype.finally.length, Promise.prototype.finally.name].join());`),
  SLOW,
);
