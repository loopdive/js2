// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8119 — @@iterator on the Prepared path: Array.prototype's and %TypedArray%.prototype's are their `values`,
// %IteratorPrototype%'s answers its `this`, and a for-of or Array.from over an array iterator object runs its pristine
// `next` in place; the walk over an array's indices stands for the default iterator only while it is pristine.
import { describe, it } from "vitest";

import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;

describe("#8119 @@iterator as held realm properties", () => {
  it(
    "Array.prototype's and %TypedArray%.prototype's @@iterator are their values, and %IteratorPrototype%'s answers this",
    () =>
      agreesWithNode(
        `var out = "";
out += (Array.prototype[Symbol.iterator] === Array.prototype.values) + ",";
var t = new Int8Array([1, 2]);
out += (Int8Array.prototype[Symbol.iterator] === Object.getPrototypeOf(Int8Array.prototype).values) + ",";
var it = [1, 2][Symbol.iterator]();
out += it.next().value + ",";
var ip = Object.getPrototypeOf(Object.getPrototypeOf(it));
out += ip[Symbol.iterator].call(5) + "," + ip.hasOwnProperty(Symbol.iterator) + ip[Symbol.iterator].name;
out += ip[Symbol.iterator].length + "," + (it[Symbol.iterator]() === it);`,
      ),
    SLOW,
  );

  it(
    "a for-of and Array.from over an array iterator object step it from where it is (#8083's refused case)",
    () =>
      agreesWithNode(
        `var out = "";
var it = [1, 2, 3].values();
it.next();
out += Array.from(it).join() + ";";
for (const p of [5, 6].entries()) out += p[0] + "=" + p[1] + ",";
for (const k of new Int8Array([3, 4]).keys()) out += k;
var o = {};
o[Symbol.iterator] = function () { return [7, 8][Symbol.iterator](); };
out += ";" + Array.from(o).join();`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "the walk over indices stands for a pristine default iterator only",
    () =>
      agreesWithNode(
        `var out = "";
var calls = 0;
var values = Array.prototype[Symbol.iterator];
Array.prototype[Symbol.iterator] = function () { calls++; return values.call(this); };
for (const x of [1, 2]) out += x;
var p = Object.getPrototypeOf([].values());
var next = p.next;
p.next = function () { var r = next.call(this); if (!r.done) r.value *= 10; return r; };
for (const x of [1, 2]) out += "," + x;
out += ";" + calls + Array.from([3]).join();`,
        true,
        undefined,
        freshRealmOut,
      ),
    SLOW,
  );

  it(
    "a default iterator over a TypedArray reads its own length, whichever prototype's values it is",
    () =>
      agreesWithNode(
        `var out = "";
var t = new Int8Array([1, 2, 3]);
Object.defineProperty(t, "length", { value: 1 });
t[Symbol.iterator] = Array.prototype.values;
var n = 0;
for (const x of t) n++;
out += n + "|" + Array.from(t).length + "|" + Array.from(Array.prototype.values.call(t)).length;`,
      ),
    SLOW,
  );

  it(
    "a replaced %ArrayIteratorPrototype%.next runs on the iterator the default @@iterator creates",
    () =>
      agreesWithNode(
        `var out = "";
var a = [1, 2, 3];
var t = new Int8Array([4, 5]);
var p = Object.getPrototypeOf(a.values());
var next = p.next;
p.next = function () { var r = next.call(this); if (!r.done) r.value = r.value * 10; return r; };
for (let x of a) out += x + ",";
out += "|" + Array.from(a).join() + "|" + Array.from(t).join();
var [q, r] = a;
out += "|" + q + r;`,
        true,
        runnerOptions(),
        freshRealmOut,
      ),
    SLOW,
  );

  it(
    "a program that reads @@iterator off arrays keeps a certain miss of `next`",
    () =>
      agreesWithNode(
        `var out = "";
var o = {};
out += ("next" in o) + "," + ("x" in o) + ",";
var a = [1];
out += a[Symbol.iterator]().next().value + a.values().next().value;`,
      ),
    SLOW,
  );
});
