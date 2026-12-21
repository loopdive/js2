// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8350 — the realm models a constructor's string keys in part and its Symbol keys whole: a Symbol a built-in
// constructor does not own is a miss, so `instanceof` in a program that holds Symbols reaches Function.prototype's
// @@hasInstance instead of the run-time abort.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;

it(
  "instanceof a built-in constructor in a program that holds Symbols",
  async () =>
    agreesWithNode(`var s = Symbol("foo");
function User() {}
var out = [{} instanceof Object, [] instanceof Array, [] instanceof Object, {} instanceof Array,
  new Error("e") instanceof Error, new Map() instanceof Map, new User() instanceof Object, new User() instanceof User,
  (function () {}) instanceof Function, 1 instanceof Object, Object.create(null) instanceof Object].join();
var C = Object;
out += [{} instanceof C, typeof s].join();`),
  SLOW,
);

it(
  "instanceof reads the inherited @@hasInstance again once the program deleted its own from the constructor",
  async () =>
    agreesWithNode(
      `Object.defineProperty(Array, Symbol.hasInstance, { value: function () { return "yes"; }, configurable: true });
delete Array[Symbol.hasInstance];
var out = [{} instanceof Array, [] instanceof Array].join();`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  SLOW,
);

it(
  "a Symbol key of a constructor: absent, then written, then deleted, beside its @@species",
  async () =>
    agreesWithNode(
      `var s = Symbol("own");
var has = Object.prototype.hasOwnProperty;
var out = [has.call(Object, s), has.call(Map, Symbol.species), has.call(Object, Symbol.species)].join();
Object.defineProperty(Set, s, { value: 1, configurable: true });
out += [has.call(Set, s), Object.getOwnPropertyDescriptor(Set, s).value, delete Set[s], has.call(Set, s)].join();
out += [delete Array[Symbol.species], has.call(Array, Symbol.species), Array[Symbol.species] === undefined].join();`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  SLOW,
);
