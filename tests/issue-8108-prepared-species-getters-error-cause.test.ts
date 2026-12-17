// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8108 — on the Prepared path each species constructor (%Array%, %ArrayBuffer%, %Map%, %Promise%, %RegExp%, %Set%,
// %TypedArray%) has its own `@@species` accessor whose getter returns `this`; Promise's SpeciesConstructor reads it,
// and ArraySpeciesCreate and TypedArraySpeciesCreate abort by name where a program redefined a realm constructor's. An Error constructor's
// `options.cause` is InstallErrorCause's own non-enumerable `cause`. A program that redefines a species restores the
// original descriptor at its end: node runs it in this worker's realm.
import { runInNewContext } from "node:vm";
import { afterEach, it, vi } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";
import { abortsAtRunTime, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;

it(
  "each species constructor's @@species: the accessor's descriptor, its getter and the value it answers",
  async () =>
    printsAsNode(`var TypedArray = Object.getPrototypeOf(Int8Array);
var ctors = [Array, ArrayBuffer, Map, Promise, RegExp, Set, TypedArray];
var getters = [];
for (var i = 0; i < ctors.length; i++) {
  var d = Object.getOwnPropertyDescriptor(ctors[i], Symbol.species);
  getters.push(d.get);
  print([typeof d.get, d.set, d.enumerable, d.configurable, d.get.name, d.get.length].join());
  print(ctors[i][Symbol.species] === ctors[i]);
}
print(getters[0] !== getters[3]);`),
  SLOW,
);

it(
  "Promise's SpeciesConstructor reads the redefined @@species of %Promise%",
  async () =>
    printsAsNode(`var original = Object.getOwnPropertyDescriptor(Promise, Symbol.species);
var log = [];
function Species(executor) { log.push("constructed"); return new Promise(executor); }
Object.defineProperty(Promise, Symbol.species, {
  get: function () { log.push("species"); return Species; },
  configurable: true,
});
Promise.resolve(1).then(function (v) { print("then " + v + " " + log.join()); });
Object.defineProperty(Promise, Symbol.species, original);
print(Promise[Symbol.species] === Promise);`),
  SLOW,
);

it(
  "ArraySpeciesCreate and TypedArraySpeciesCreate read a realm constructor's redefined @@species",
  async () =>
    printsAsNode(`var original = Object.getOwnPropertyDescriptor(Array, Symbol.species);
Object.defineProperty(Array, Symbol.species, { get: function () { print("read"); return Array; }, configurable: true });
print([1, 2].concat([3]).length + " " + [1, 2, 3].slice(1).join());
Object.defineProperty(Array, Symbol.species, original);
print(Int8Array[Symbol.species] === Int8Array);
print(new Int8Array([1, 2, 3]).map(function (x) { return x * 2; }).join());`),
  SLOW,
);

it.each([
  ["Array", "[1, 2].slice(1);"],
  ["Int8Array", "new Int8Array(2).slice(1);"],
])(
  "a redefined @@species of %s is the run-time abort",
  async (name, use) =>
    abortsAtRunTime(
      `Object.defineProperty(${name}, Symbol.species, { get: function () { return undefined; } });\n${use}`,
      runnerOptions(),
      "a redefined @@species of a realm constructor",
      (body) => runInNewContext(body),
    ),
  SLOW,
);

it(
  "InstallErrorCause: an options object's own or inherited cause, non-enumerable, read after the message",
  async () =>
    printsAsNode(`var d = Object.getOwnPropertyDescriptor(new Error("m", { cause: 1 }), "cause");
print([d.value, d.writable, d.enumerable, d.configurable].join());
print(Error("x", {}).hasOwnProperty("cause") + " " + new RangeError(undefined, 5).hasOwnProperty("cause"));
print(new TypeError("t", { cause: undefined }).hasOwnProperty("cause"));
print(new SyntaxError("s", Object.create({ cause: "inherited" })).cause);
var order = [];
var message = { toString: function () { order.push("message"); return "m"; } };
var options = { get cause() { order.push("cause"); return "c"; } };
var a = new AggregateError([1], message, options);
print(order.join() + " " + a.cause + " " + a.errors.length + " " + Object.keys(a).length);
try {
  new Error("m", { get cause() { throw new EvalError("boom"); } });
} catch (x) {
  print(x.message + " " + (x instanceof EvalError));
}`),
  SLOW,
);
