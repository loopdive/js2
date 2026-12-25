// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9028 — %TypedArray%.prototype.set of a function or a proxy (array-likes, whatever the proxy's target is), and a class
// whose heritage is a TypedArray constructor the program does not spell in its `extends` clause.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const REPORT = `
function attempt(f) { try { return String(f()); } catch (e) { return e.name; } }
`;

it.each([
  [
    "set reads a function and a proxy as array-likes",
    `${REPORT}
var fn = function (a, b) {}; fn[0] = 5; fn[1] = 6;
var log = [];
var traced = new Proxy({}, { get: function (t, k) { log.push(String(k)); return k === "length" ? 2 : 7; } });
function filled(source, offset) { var u = new Uint8Array(4); u.set(source, offset); return u; }
var out = [fn, traced, new Proxy([3, 4], {}), new Proxy(function () {}, {}), new Proxy(new Uint8Array(2), {}),
  new Uint8Array([8, 9]), [1, 2]].map(function (source) {
    return attempt(function () { return filled(source, 1); });
  }).concat(attempt(function () { return filled(traced, 3); }), log.join()).join("|");`,
  ],
  [
    "set of a proxy into BigInt elements converts each element",
    `${REPORT}
var u = new BigInt64Array(3);
var out = [attempt(function () { u.set(new Proxy(["1", true], {}), 1); return u; }),
  attempt(function () { u.set(new Proxy([1], {})); return u; })].join("|");`,
  ],
  [
    "a class extends a TypedArray constructor held in a variable",
    `${REPORT}
var out = [Uint8Array, Float64Array, Int16Array].map(function (Base) {
  class Derived extends Base {
    constructor(...rest) { super(...rest); this.made = rest.length; }
    last() { return this[this.length - 1]; }
  }
  var d = new Derived([1, 2, 3]);
  var part = d.subarray(1);
  return [d.last(), d.made, d instanceof Derived, d instanceof Base, part instanceof Derived, part.made,
    new Derived(d.buffer, 0, 1).length, attempt(function () { return new Derived(-1); })].join();
}).join("|");`,
  ],
  [
    "a held BigInt64Array as heritage, a derived newTarget, and buffers detached while set reads its source",
    `${REPORT}
function extend(Base) { return class extends Base {}; }
var Big = extend(BigInt64Array), Bytes = extend(Uint8Array), Other = extend(Uint8Array);
var made = Reflect.construct(Bytes, [2], Other);
function detaching(key) {
  var u = new Uint8Array(2), source = { length: 1, 0: 1 };
  Object.defineProperty(source, key, { get: function () { u.buffer.transfer(); return 1; } });
  return attempt(function () { u.set(source); return u.length; });
}
var out = [attempt(function () { return new Big([1n, 2n]); }), attempt(function () { return new Big([1]); }),
  made instanceof Other, made instanceof Bytes, made.length, detaching("length"), detaching("0")].join("|");`,
  ],
  [
    "a class extends one of several classes and constructors",
    `${REPORT}
class Own { constructor(n) { this.length = n; } }
var out = [Own, Uint8Array, Map].map(function (Base) {
  var Derived = Base === Map ? class extends Map {} : class extends Base {};
  var d = new Derived(Base === Map ? [] : 2);
  return [d.length, d.size, d instanceof Base].join();
}).join("|");`,
  ],
])("%s", (_, program) => agreesWithNode(program, true, runnerOptions()), 60_000);
