// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8108 — on the Prepared path each species constructor (%Array%, %ArrayBuffer%, %Map%, %Promise%, %RegExp%,
// %Set%, %TypedArray%) has its own `@@species` accessor whose getter returns `this`; Promise's SpeciesConstructor
// reads it. TypedArraySpeciesCreate follows a redefinition. ArraySpeciesCreate guards the original
// accessor. An Error constructor's `options.cause` is InstallErrorCause's own non-enumerable `cause`. A
// program that redefines a species restores the original descriptor at its end: node runs it in this worker's
// realm.
import { runInNewContext } from "node:vm";
import { afterEach, it, vi } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";
import { abortsAtRunTime, runnerOptions, agreesWithNode, freshRealmOut } from "./helpers/prepared-node-agreement.js";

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
  "Promise's SpeciesConstructor: a species getter that throws, answers undefined or answers a non-constructor",
  async () =>
    printsAsNode(`var original = Object.getOwnPropertyDescriptor(Promise, Symbol.species);
function redefine(get) { Object.defineProperty(Promise, Symbol.species, { get: get, configurable: true }); }
var p = Promise.resolve(1);
redefine(function () { throw new EvalError("species"); });
try { p.then(function () {}); } catch (x) { print("threw " + (x instanceof EvalError)); }
redefine(function () { return undefined; });
p.then(function (v) { print("default " + v); });
redefine(function () { return 1; });
try { p.then(function () {}); } catch (x) { print("threw " + (x instanceof TypeError)); }
Object.defineProperty(Promise, Symbol.species, original);`),
  SLOW,
);

it(
  "ArraySpeciesCreate and TypedArraySpeciesCreate read a realm constructor's redefined @@species getter",
  async () =>
    printsAsNode(`var TypedArray = Object.getPrototypeOf(Int8Array);
var originals = [Object.getOwnPropertyDescriptor(Array, Symbol.species),
  Object.getOwnPropertyDescriptor(TypedArray, Symbol.species)];
Object.defineProperty(Array, Symbol.species, { get: function () { print("array"); return Array; }, configurable: true });
// V8 answers a typed array's species without calling the getter, so this one prints nothing.
Object.defineProperty(TypedArray, Symbol.species, { get: function () { return this; }, configurable: true });
print([1, 2].concat([3]).length + " " + [1, 2, 3].slice(1).join());
print(new Int8Array([1, 2, 3]).map(function (x) { return x * 2; }).join());
Object.defineProperty(Array, Symbol.species, { get: function () { throw new EvalError("species"); }, configurable: true });
try { [1].slice(0); } catch (x) { print("threw " + (x instanceof EvalError)); }
Object.defineProperty(Array, Symbol.species, originals[0]);
Object.defineProperty(TypedArray, Symbol.species, originals[1]);`),
  SLOW,
);

it.each([["Array", "[1, 2].slice(1);"]])(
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
}
var traps = [];
var proxy = new Proxy({ cause: "p" }, {
  has: function (t, k) { traps.push("has " + k); return k in t; },
  get: function (t, k) { traps.push("get " + k); return t[k]; },
});
print(new Error("m", proxy).cause + " " + traps.join());
try {
  new Error("m", new Proxy({}, { has: function () { throw new EvalError("has"); } }));
} catch (x) {
  print(x.message + " " + (x instanceof EvalError));
}`),
  SLOW,
);

it(
  "a nullish redefinition of a TypedArray species selects the exemplar default",
  async () =>
    agreesWithNode(
      `var a=new Int8Array(2),calls=0;
a.constructor=Uint16Array; Object.defineProperty(Uint16Array,Symbol.species,{get:function(){calls++;return undefined;}});
var r=a.slice(1);var out=calls+"|"+(r.constructor === Int8Array)+"|"+r.length;`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  SLOW,
);

it(
  "observes deletion and restoration of own species accessors on constructors",
  async () =>
    printsAsNode(`var ctors = [Array, ArrayBuffer, Map, Promise, RegExp, Set, Object.getPrototypeOf(Int8Array)];
for (var i = 0; i < ctors.length; i++) {
  var c = ctors[i];
  var d = Object.getOwnPropertyDescriptor(c, Symbol.species);
  print(Object.prototype.hasOwnProperty.call(c, Symbol.species));
  print(delete c[Symbol.species]);
  print(Object.prototype.hasOwnProperty.call(c, Symbol.species));
  print(Object.getOwnPropertyDescriptor(c, Symbol.species) === undefined);
  Object.defineProperty(c, Symbol.species, d);
  print(Object.prototype.hasOwnProperty.call(c, Symbol.species));
}`),
  SLOW,
);
