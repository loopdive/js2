// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9593: an array's length is read from the array, and `call` of a built-in from Function.prototype. The rows bring every
// other value to the same places, and are checked against node.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;

const PROGRAM = `
var out = "";
function put(f) { var v; try { v = f(); } catch (e) { v = e.name; } out += String(v) + ";"; }
// The reader is in programs that push to arrays.
[0].push(0);
function len(x) { return x.length; }
var has = Object.prototype.hasOwnProperty, call = Function.prototype.call;
function own(o, k) { return has.call(o, k); }
`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "the length of arrays",
    `var a = [1, 2, 3]; put(() => len(a)); a.length = 1; put(() => len(a)); a[5] = 1; put(() => len(a)); a.push(2); put(() => len(a));
a.length = 4294967295; put(() => len(a)); a.length = 0; put(() => len(a)); put(() => len(Object.freeze([1, 2])));
var d = [1, 2]; Object.defineProperty(d, "length", { writable: false }); put(() => { "use strict"; d.push(1); }); put(() => len(d));
Object.setPrototypeOf(d, null); put(() => len(d)); put(() => { var n = 0, x = [4, 5, 6]; for (var i = 0; i < x.length; i++) { n += x[i]; if (i === 0) x.push(7); } return n; });`,
  ],
  [
    "the length of everything else",
    `class S extends Array { get length() { return 77; } } class T extends Array {}
[new S(), new T(3), "abc", "", { length: 7 }, {}, function (p, q) {}, new Uint8Array(4), Array.prototype, { get length() { return 9; } },
  Object.create([1, 2, 3]), new Proxy([1, 2], { get: (t, k) => (k === "length" ? 42 : t[k]) }), new String("ab"), 5, true, null, undefined]
  .forEach(function (v) { put(() => len(v)); }); (function () { put(() => len(arguments)); })(1, 2);`,
  ],
  [
    "`call` of a built-in and of others",
    `put(() => own({ a: 1 }, "a")); put(() => own({ a: 1 }, "b")); put(() => [].slice.call([1, 2, 3], 1)); put(() => Math.max.apply(null, [1, 2]));
[has, Uint8Array, Uint8Array.from, RangeError, function () {}, () => 1, class {}, class extends Array {}, function* () {}, async function () {}]
  .forEach(function (f) { put(() => f.call === call); });`,
  ],
  [
    "another property of Function.prototype",
    `Function.prototype.num = 7; [has, Math.max, Uint8Array.from, RangeError, function () {}, class extends Array {}].forEach(function (f) { put(() => f.num); });
Math.max.num = 8; put(() => Math.max.num); delete Math.max.num; put(() => Math.max.num); delete Function.prototype.num; put(() => Math.max.num);`,
  ],
  [
    "a built-in gets its own `call`",
    `has.call = function () { return "own"; }; put(() => own({ a: 1 }, "a")); delete has.call; put(() => own({ a: 1 }, "a"));
Object.defineProperty(has, "call", { get() { out += (this === has) + " "; return function () { return "read"; }; }, configurable: true });
put(() => own({}, "a")); delete has.call; put(() => own({}, "a"));`,
  ],
  [
    "Function.prototype changes its `call`",
    `Function.prototype.call = function () { return "patched"; }; put(() => own({}, "a")); put(() => own({}, "a"));
delete Function.prototype.call; put(() => own({}, "a")); Object.prototype.call = function () { return "root"; }; put(() => own({}, "a"));
delete Object.prototype.call; Object.defineProperty(Function.prototype, "call", { get() { out += (this === has) + " "; return call; } }); put(() => own({ z: 1 }, "z"));`,
  ],
];

describe("#9593 lengths of arrays and calls of built-ins", () => {
  it.each(ROWS)(
    "%s",
    async (_, source) => agreesWithNode(PROGRAM + source, false, runnerOptions(), freshRealmOut),
    SLOW,
  );

  // (#10791) Where a receiver may be a proxy, the reads have another form.
  it.each([
    ["a loop", ""],
    ["a loop beside a proxy", "var proxy = new Proxy({}, {}); "],
  ])(
    "%s reads the length from the array",
    async (_, before) => {
      const result = await compileAfterRpc(
        `${before}var out = 0; [[1, 2]].forEach(function (a) { a.push(3); for (var i = 0; i < a.length; i++) out += a[i]; });`,
        { ...runnerOptions(), emitWat: true },
      );
      expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
      expect(watFunctionNames(result.wat!)).toEqual(expect.arrayContaining(["__read_array_length"]));
    },
    SLOW,
  );
});
