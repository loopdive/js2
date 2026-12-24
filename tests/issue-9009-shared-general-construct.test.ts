// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9009 — the general [[Construct]] over an argument vector, and the list of an iterable, are one shared function each:
// every `new C(...args)` and `Reflect.construct` used to write the construction of every built-in the program names,
// and each of those the walk through everything iterable. The answers agree with node
// (tests/helpers/prepared-node-agreement.ts); the sharing is read from the emitted module.
import { expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;
const CONSTRUCT = "__construct_list";
const LIST = "__iterable_list";
const OUTCOME = `function outcome(f) { try { return String(f()); } catch (e) { return e.name; } }`;

async function emittedWat(source: string): Promise<string> {
  const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  return result.wat!;
}

it.each([
  [
    "Reflect.construct and a spread `new` of source functions, classes, bound functions and built-ins",
    `${OUTCOME}
function F(a, b) { this.sum = a + b; this.nt = new.target; }
class C { constructor(...xs) { this.xs = xs; this.nt = new.target; } }
class D extends C {}
class Q extends AggregateError {}
var B = F.bind(null, 40), list = [[1, 2], 3];
var out = [new F(...[1, 2]).sum, Reflect.construct(F, [1, 2], C) instanceof C, Reflect.construct(B, [2]).sum,
  Reflect.construct(B, [2]).nt === F, Reflect.construct(B, [2], C).nt === C, new C(...list).xs.length,
  outcome(function () { return Reflect.construct(C, "ab"); }), new Q([1]).errors.length].join();`,
  ],
  [
    "each check comes before the list is read, and the new target decides the prototype",
    `${OUTCOME}
var log = "", held = [Map, Set, Date, AggregateError, Uint8Array, Array, Error];
var logged = { get length() { log += "L"; return 0; } };
var out = [outcome(function () { return Reflect.construct(Math.max, logged); }),
  outcome(function () { return Reflect.construct(Map, logged, Math.max); }), log];
function N() {}
// A held built-in is served where the program names it as a target or a heritage.
class Named { static of() { return [Reflect.construct(Set, []), Reflect.construct(Date, []), Reflect.construct(Array, []),
  Reflect.construct(Error, []), Reflect.construct(AggregateError, [[]])]; } }
for (var i = 0; i < held.length; i++) {
  // Map and Set look up their adder on the new object, which N.prototype does not have.
  var C = held[i], list = i < 2 ? [] : [[]], made = Reflect.construct(C, list, N), plain = new C(...list);
  out.push(made instanceof N, Object.getPrototypeOf(plain) === C.prototype);
}
out = out.join();`,
  ],
  [
    "an AggregateError and a TypedArray list the same iterables, and only one of them needs an iterator",
    `${OUTCOME}
function* three() { yield 1; yield 2; yield 3; }
var closed = 0, broken = { [Symbol.iterator]() { return { next() { throw new RangeError("n"); }, return() { closed++; } }; } };
var sources = [[1, 2], new Set([4, 5]), new Map([[1, 2]]).values(), three(), new Uint8Array([7, 8]),
  { length: 2, 0: 5, 1: 6 }, {}, undefined, null, 5, NaN, true, function (a, b) {}, broken, new Proxy([1, 2], {})];
var out = [];
for (var i = 0; i < sources.length; i++) {
  var errors = outcome(function () { return new AggregateError(sources[i], "m").errors.join("+"); });
  out.push(errors);
}
sources[3] = three(); sources[2] = new Map([[1, 2]]).values();
for (var i = 0; i < sources.length; i++) {
  out.push(outcome(function () { return new Uint8Array(sources[i]).join("+"); }));
}
out.push(closed);
out = out.join("|");`,
  ],
  [
    "the list is read whole before the first element is converted",
    `var log = "";
function value(n) { return { valueOf() { log += "v" + n; return n; } }; }
function* values() { log += "a"; yield value(1); log += "b"; yield value(2); log += "c"; }
var typed = new Float64Array(values());
var out = typed.join() + log + (new AggregateError([1]).errors !== new AggregateError([1]).errors);`,
  ],
])(
  "agrees with node: %s",
  async (_name, source) => {
    await agreesWithNode(source, true, runnerOptions());
  },
  SLOW,
);

it(
  "every general construction calls the one function, and holds none of the constructions",
  async () => {
    const wat = await emittedWat(`var held = [AggregateError, Map, Uint8Array, Date, Promise];
function first(C, xs) { return new C(...xs); }
function second(C, xs, N) { return Reflect.construct(C, xs, N); }
var out = String(first(held[1], [])) + second(held[1], [], held[1]);`);
    const names = watFunctionNames(wat);
    const targetsOf = (name: string) => watCallTargets(wat, watFunction(wat, name));
    const constructions = (name: string) => targetsOf(name).filter((target) => target.endsWith("create-typed-array"));
    expect([CONSTRUCT, LIST].map((shared) => names.filter((name) => name === shared).length)).toEqual([1, 1]);
    expect(constructions(CONSTRUCT)).not.toEqual([]);
    for (const site of ["first", "second"]) {
      expect(targetsOf(site)).toContain(CONSTRUCT);
      expect(constructions(site)).toEqual([]);
    }
  },
  SLOW,
);

it(
  "a call that spells its built-in keeps the one construction",
  async () => {
    const source = `function N() {}
var out = String(Reflect.construct(Map, [[[1, 2]]], N) instanceof N);`;
    expect(watFunctionNames(await emittedWat(source))).not.toContain(CONSTRUCT);
  },
  SLOW,
);
