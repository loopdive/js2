// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8976 — a class that extends a built-in kept in a binding or a property, and a built-in's method called through the
// descriptor of a key no source text spells, as Node's `primordials.js` has them.
import { it } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 240_000;
const KEPT = `const kept = {};
kept.Map = Map; kept.Set = Set; kept.Error = Error; kept.Array = Array; kept.Promise = Promise;\n`;

it.each([
  [
    "a class extends a destructured built-in",
    `${KEPT}var out = (function () {
  const { Map, Set } = kept;
  class SafeMap extends Map { count() { return this.size; } }
  class SafeSet extends Set {}
  const map = new SafeMap([[1, 2]]);
  return [map.count(), map.get(1), map instanceof kept.Map, new SafeSet([1, 1]).size, new SafeSet() instanceof SafeSet];
})().join();`,
  ],
  [
    "a class extends a property that holds a built-in",
    `${KEPT}class Failure extends kept.Error { constructor(m) { super(m); this.code = 1; } }
class List extends kept["Array"] {}
const failure = new Failure("m"), list = new List(1, 2, 3);
var out = [String(failure), failure.code, failure instanceof Error, list.length, Array.isArray(list)].join();`,
  ],
  [
    "a local class or function of a built-in's name is itself",
    `var out = (function () {
  function Map() { this.own = 1; }
  class Heir extends Map {}
  return [new Heir().own, "size" in new Heir()];
})().concat(new Map([[1, 2]]).size).join();`,
  ],
  [
    "Reflect.construct of a property that holds a built-in",
    `${KEPT}function Heir() {}
Heir.prototype = Object.create(Map.prototype);
const map = Reflect.construct(kept.Map, [[[1, 2]]], Heir);
var out = [map.get(1), map instanceof Heir].join();`,
  ],
  [
    "`instanceof` beside a list of the own keys of any object",
    `const count = (o) => Reflect.ownKeys(o).length;
class A {}
var out = [count({}), new A() instanceof A, [] instanceof A, count instanceof Function].join();`,
  ],
  [
    "Node's makeSafe",
    `const uncurryThis = Function.prototype.bind.bind(Function.prototype.call), call = uncurryThis(Function.prototype.call);
function makeSafe(unsafe, safe, next) {
  const dummy = new unsafe();
  Reflect.ownKeys(unsafe.prototype).forEach((key) => {
    if (Reflect.getOwnPropertyDescriptor(safe.prototype, key)) return;
    const desc = Reflect.getOwnPropertyDescriptor(unsafe.prototype, key);
    if (typeof desc.value === "function" && desc.value.length === 0 && call(desc.value, dummy)?.next === next) wrapped++;
    Reflect.defineProperty(safe.prototype, key, { __proto__: null, ...desc });
  });
  Object.setPrototypeOf(safe.prototype, null);
  return safe;
}
let wrapped = 0;
const nextOf = (iterable) => Reflect.getPrototypeOf(iterable[Symbol.iterator]()).next;
const SafeMap = makeSafe(Map, class SafeMap extends Map {}, nextOf(new Map()));
const maps = wrapped;
const SafeSet = makeSafe(Set, class SafeSet extends Set {}, nextOf(new Set()));
const map = new SafeMap([[1, 2]]);
var out = [maps, wrapped, [...map].join(), map.size, new SafeSet([1, 1]).size, map instanceof Map].join();`,
  ],
])("agrees with node: %s", async (_label, source) => agreesWithNode(source, true, runnerOptions()), SLOW);

it.each([
  [
    "a class extends a built-in under another name",
    `const held = { mine: Map }; const M = held.mine; class Heir extends M {} var out = String(new Heir().size);`,
    "super() of a realm built-in constructor no class names as its heritage",
  ],
  [
    "a method read off a descriptor in a spelling the program's plan misses",
    `const key = Reflect.ownKeys(Map.prototype).find((name) => name === "cl" + "ear");
var out = String(Reflect.getOwnPropertyDescriptor(Map.prototype, key).value.call(new Map()));`,
    "call through a value of a built-in the realm cannot call",
  ],
])(
  "still aborts by name: %s",
  async (_label, source, reason) => void (await abortsAtRunTime(source, runnerOptions(), reason)),
  SLOW,
);
