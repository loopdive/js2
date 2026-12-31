// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const PROGRAM = `var out = "";
function put(v) { out += String(v) + ";"; }
function attempt(f) { try { return String(f()); } catch (e) { return e.name; } }
class List extends Array {}
var values = [[1, 2], [], { a: 1 }, "ab", 5, true, null, undefined, function f() {}, Symbol("s"), new Uint8Array(2), new Map([[1, 2]]), new Set([3]),
  new Date(0), List.of(4), Array.prototype, Object.create([1]), new Proxy([5, 6], {}), new Proxy({}, {}), new Proxy(function () {}, {}), new String("cd"), 10n];
function each(f) { put(values.map(function (v) { return attempt(function () { return f(v); }); }).join()); }
`;
const ROWS: readonly (readonly [string, string])[] = [
  [
    "Array.isArray, loops, spreads and array methods over every kind of value",
    `each(function (v) { return Array.isArray(v); }); each(function (v) { var n = 0; for (var x of v) n += 1; return n; }); each(function (v) { return [...v].length; });
each(function (v) { return Array.prototype.indexOf.call(v, 2); }); each(function (v) { return Array.prototype.slice.call(v, 0, 1).length; }); each(function (v) { var [a, b] = v; return typeof a + typeof b; }); each(function (v) { return Array.from(v).length; });
var r = Proxy.revocable([], {}); r.revoke(); put(attempt(function () { return Array.isArray(r.proxy); })); put(Array.isArray(new Proxy(new Proxy([], {}), {})));`,
  ],
  [
    "iterators that the program defines",
    `var own = { [Symbol.iterator]: function () { var n = 0; return { next: function () { return { done: n++ > 2, value: n }; } }; } }, a = [1, 2]; function sum(v) { var s = 0; for (var x of v) s += x; return s; }
put(sum(own)); a[Symbol.iterator] = own[Symbol.iterator]; put(sum(a)); delete a[Symbol.iterator]; put(sum(a)); var old = Array.prototype[Symbol.iterator]; Array.prototype[Symbol.iterator] = own[Symbol.iterator]; put(sum([7])); Array.prototype[Symbol.iterator] = old; put(sum([7]));`,
  ],
  [
    "objects that are linked to a proxy",
    `function sum(v) { var s = 0; for (var x of v) s += x; return s; } var link = new Proxy(Array.prototype, {});
[[1, 2], { 0: 1, 1: 2, length: 2 }].forEach(function (v) { Object.setPrototypeOf(v, link); put(sum(v)); put([...v].length); put(Array.from(v).join()); put(Array.prototype.indexOf.call(v, 2)); put(Array.isArray(v)); });`,
  ],
];
describe("#9718 arrays first", () => {
  it.each(ROWS)(
    "%s",
    async (_, source) => agreesWithNode(PROGRAM + source, false, runnerOptions(), freshRealmOut),
    SLOW,
  );
});
