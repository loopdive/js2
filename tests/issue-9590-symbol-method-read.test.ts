// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9590: the method an object or its prototype holds under a well-known symbol is read in one step. The rows take the
// places away where that step may answer, and are checked against node.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;

const PROGRAM = `
var out = "";
function put(f) { var v; try { v = f(); } catch (e) { v = e.name; } out += String(v) + ";"; }
function all(x) { var o = []; for (var v of x) o.push(v); return o.join(); }
`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "an own iterator in a grown table shadows the iterator on a small prototype",
    `var proto = { [Symbol.iterator]() { return [1].values(); } };
var child = Object.create(proto);
child[Symbol.iterator] = function () { return [2].values(); };
put(() => all(child));
for (var i = 0; i < 12; i++) child["field" + i] = i;
put(() => all(child));
delete child[Symbol.iterator]; put(() => all(child));
Object.defineProperty(child, Symbol.iterator, { get() { out += "get "; return function () { return [3].values(); }; } });
put(() => all(child));`,
  ],
  [
    "an array has its own iterator",
    `var a = [4, 5]; a[Symbol.iterator] = function () { return [7, 8, 9].values(); }; put(() => all(a));
var b = [1]; Object.defineProperty(b, Symbol.iterator, { get() { out += "get "; return function* () { yield this === b; }; } }); put(() => all(b));
[undefined, null, 5].forEach(function (v) { var c = [1]; c[Symbol.iterator] = v; put(() => all(c)); });
delete a[Symbol.iterator]; put(() => all(a));`,
  ],
  [
    "the prototype changes",
    `class S extends Array {} class T extends Array { *[Symbol.iterator]() { yield "t"; } }
put(() => all(S.from([1, 2]))); put(() => all(new T())); var n = [1, 2]; Object.setPrototypeOf(n, null); put(() => all(n));
var i = { next() { return { done: this.n > 2, value: this.n++ }; }, n: 0, [Symbol.iterator]() { return this; } };
var far = Object.create(Object.create(i)); far.n = 0; put(() => all(far)); put(() => all(Object.create([5, 6])));`,
  ],
  [
    "every kind of iterable, and values that are none",
    `function* g() { yield 1; yield 2; }
[new Map([[1, 2]]), new Set([3, 4]), "xyz", new Uint8Array(2), g(), {}, function () {}, 5, null].forEach(function (v) { put(() => all(v)); });
put(() => [..."ab", ...[1]].join());`,
  ],
  [
    "Array.prototype loses, changes and inherits its iterator",
    `var kept = Array.prototype[Symbol.iterator], step = Object.getPrototypeOf([].values()), next = step.next, steps = 0;
Array.prototype[Symbol.iterator] = function* () { yield "p"; }; put(() => all([1, 2])); delete Array.prototype[Symbol.iterator]; put(() => all([1]));
Object.prototype[Symbol.iterator] = function* () { yield "root"; }; put(() => all([1])); delete Object.prototype[Symbol.iterator];
Array.prototype[Symbol.iterator] = kept; put(() => all([1, 2]));
step.next = function () { steps++; return next.call(this); }; put(() => all([1, 2])); put(() => steps);`,
  ],
  [
    "a text asks its argument for a method",
    `put(() => "aXbX".replace(/X/g, "-")); put(() => "a1b".split(/1/)); put(() => "ab".match(/b/).index);
var r = /X/; r[Symbol.replace] = () => "own"; put(() => "aX".replace(r, "q")); var o = { [Symbol.split]: () => "s" }; put(() => "a".split(o));
put(() => "aX".replace(Object.create(o), "q")); var kept = RegExp.prototype[Symbol.replace];
RegExp.prototype[Symbol.replace] = () => "patched"; put(() => "aX".replace(/X/, "q")); RegExp.prototype[Symbol.replace] = kept;`,
  ],
];

describe("#9590 methods under well-known symbols", () => {
  it.each(ROWS)(
    "%s",
    async (_, source) => agreesWithNode(PROGRAM + source, false, runnerOptions(), freshRealmOut),
    SLOW,
  );

  it(
    "a loop asks the array itself first",
    async () => {
      const result = await compileAfterRpc(
        `var out = 0, row = [1, 2];
         row[Symbol.iterator] = function () { return [5].values(); };
         [row, [3, 4]].forEach(function (a) { for (var v of a) out += v; });
         if (out !== 12) throw new Error();`,
        { ...runnerOptions(), emitWat: true },
      );
      expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
      expect(watFunctionNames(result.wat!)).toEqual(
        expect.arrayContaining([expect.stringContaining("js.object.try-read-symbol-method")]),
      );
    },
    SLOW,
  );
});
