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
    "properties that a literal and a number name",
    `function pick(o, k) { return o[k]; } function f(n) { return function () { return n; }; } var list = []; list.push(1);
var t = { 0: "zero", [167]: "a", 168: "b", "169": "c", "0170": "d", 1023: "e", 1024: "f", 4294967295: "g", [-1]: "h", 1.5: "i", x: "j", 167.0: "again" };
[0, -0, 167, "167", 168, 169, 170, "0170", 1023, 1024, 4294967295, -1, 1.5, "x", 5].forEach(function (k) { put(pick(t, k)); put(k in t); }); put(Object.keys(t).join());
for (var k in t) put(k + typeof k); delete t[168]; put(pick(t, 168)); t[168] = 1; put(pick(t, "168")); put(JSON.stringify(t)); var u = { get 167() { return "got"; }, 168() { return "called"; } }; put(pick(u, 167)); put(pick(u, 168)()); put(u[168].name);
var s = { 0: "p", length: 1 }; put(Array.prototype.join.call(s)); put({ 7: f(3) }[7]());`,
  ],
];
describe("#9718 arrays first, and tables under numbers", () => {
  it.each(ROWS)(
    "%s",
    async (_, source) => agreesWithNode(PROGRAM + source, false, runnerOptions(), freshRealmOut),
    SLOW,
  );
});
