// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8114 — array iterators on the Prepared path: Array.prototype's and %TypedArray%.prototype's `keys`, `values` and
// `entries` create a realm array iterator, whose %ArrayIteratorPrototype%.next walks what it iterates.
import { describe, it } from "vitest";

import { abortsAtRunTime, agreesWithNode } from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;
const STEP = `function step(r) {
  var v = r.value;
  return (Array.isArray(v) ? v.length + "[" + v[0] + "," + v[1] + "]" : String(v)) + ":" + r.done + ",";
}
`;

describe("#8114 array iterators", () => {
  it(
    "keys, values and entries of an Array step their kind and stay exhausted",
    () =>
      agreesWithNode(
        `${STEP}var a = [7, 8]; var out = "";
var k = a.keys(), v = a.values(), e = a.entries();
out += step(k.next()) + step(k.next()) + step(k.next()) + step(k.next()) + "|";
out += step(v.next()) + step(v.next()) + step(v.next()) + "|";
out += step(e.next()) + "|";
a.push(9); out += step(v.next()) + step(e.next()) + step(e.next()) + step(e.next());`,
      ),
    SLOW,
  );
  it(
    "a TypedArray's iterators read its length, and share %ArrayIteratorPrototype% with an Array's",
    () =>
      agreesWithNode(
        `${STEP}var t = new Int8Array([5, 6]); var out = "";
var e = t.entries(), k = t.keys(), v = t.values();
out += step(e.next()) + step(e.next()) + step(e.next()) + step(k.next()) + step(v.next());
out += Object.getPrototypeOf(v) === Object.getPrototypeOf([].keys());`,
      ),
    SLOW,
  );

  it(
    "%ArrayIteratorPrototype% has `next` and its tag, and inherits %IteratorPrototype%",
    () =>
      agreesWithNode(
        `var it = [].values(); var p = Object.getPrototypeOf(it); var out = "";
out += Object.prototype.toString.call(it) + typeof p.next + p.hasOwnProperty("next") + it.hasOwnProperty("next");
out += Object.getOwnPropertyNames(p).length + ":" + p.next.length + ":" + p.next.name;
out += Object.getPrototypeOf(Object.getPrototypeOf(p)) === Object.prototype;`,
      ),
    SLOW,
  );

  it(
    "next on another object and a method on null are TypeErrors; an array-like is iterated by its length",
    () =>
      agreesWithNode(
        `${STEP}var out = ""; var next = [].keys().next;
try { next.call({}); } catch (e) { out += e instanceof TypeError; }
try { Array.prototype.values.call(null); } catch (e) { out += e instanceof TypeError; }
var o = Array.prototype.values.call({ length: 2, 0: "x", 1: "y" });
out += step(o.next()) + step(o.next()) + step(o.next());`,
      ),
    SLOW,
  );
  it(
    "a Get that throws leaves the next step at the next index (as V8); a length that shrinks ends it",
    () =>
      agreesWithNode(
        `${STEP}var out = ""; var a = [1, 2];
Object.defineProperty(a, "0", { get: function () { throw "g"; } });
var it = a.values();
try { it.next(); } catch (e) { out += e; }
out += step(it.next());
var b = [1, 2, 3]; var v = b.values(); out += step(v.next()); b.length = 1; out += step(v.next()) + step(v.next());`,
      ),
    SLOW,
  );

  it(
    "keys of a String is the run-time abort",
    async () => {
      await abortsAtRunTime(`var it = Array.prototype.keys.call("ab"); it.next();`);
    },
    SLOW,
  );
});
