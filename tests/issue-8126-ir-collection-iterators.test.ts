// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8126 — Map and Set iterator objects on the Prepared path: `entries`, `keys`, `values` and @@iterator create one,
// %MapIteratorPrototype%.next and %SetIteratorPrototype%.next step it over the live entries in insertion order, and a
// for-of, Array.from, TypedArray or collection constructor over a Map or Set runs it by the protocol (#8083 refused
// `new Int8Array(new Set(…))` by name before).
import { describe, it } from "vitest";

import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;

describe("#8126 Map and Set iterator objects", () => {
  it(
    "entries, keys, values and @@iterator create iterators that step in insertion order",
    () =>
      agreesWithNode(
        `var out = "";
var m = new Map([[1, "a"], [2, "b"]]);
var it = m.keys();
out += it.next().value + "" + it.next().value + it.next().done + it.next().done + ",";
var e = m.entries().next().value;
out += e[0] + e[1] + e.length + m.values().next().value + ",";
var s = new Set(["x", "y"]);
var p = s.entries().next().value;
out += p[0] + p[1] + s.keys().next().value + s.values().next().value + ",";
out += (Map.prototype[Symbol.iterator] === Map.prototype.entries) + "" + (Set.prototype[Symbol.iterator] === Set.prototype.values);
out += (Set.prototype.keys === Set.prototype.values) + ",";
var r = m[Symbol.iterator]().next();
out += Object.keys(r).join("") + r.done;`,
      ),
    SLOW,
  );

  it(
    "for-of, Array.from and the constructors iterate a Map or Set, seeing entries added and passing over removed ones",
    () =>
      agreesWithNode(
        `var out = "";
var m = new Map([[1, 1], [2, 2], [3, 3]]);
for (var e of m) { out += e[0]; if (e[0] === 1) { m.delete(2); m.set(4, 4); } }
var s = new Set([5, 6]);
for (const v of s) out += v;
out += "," + Array.from(new Set([7, 8])).join("") + new Map(m).size + new Set(s).size + new Int8Array(s)[1];
var si = s.values();
si.next();
s.clear();
s.add(9);
out += "," + si.next().value + si.next().done + si.next().done;`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "next requires an iterator of its own kind, and the prototypes are complete and tagged",
    () =>
      agreesWithNode(
        `var out = "";
var m = new Map([["a", 1]]);
var mi = m.entries();
var si = new Set([1]).values();
var MP = Object.getPrototypeOf(mi);
var SP = Object.getPrototypeOf(si);
try { MP.next.call(si); } catch (err) { out += err instanceof TypeError; }
try { SP.next.call(mi); } catch (err) { out += err instanceof TypeError; }
try { MP.next.call({}); } catch (err) { out += err instanceof TypeError; }
out += "," + Object.prototype.toString.call(mi) + Object.prototype.toString.call(si);
out += "," + Object.getOwnPropertyNames(MP).join("/") + MP.next.length + MP.next.name + ("next" in mi) + ("zz" in mi);
out += "," + (Object.getPrototypeOf(MP) === Object.getPrototypeOf(Object.getPrototypeOf([].values())));
out += (mi[Symbol.iterator]() === mi);`,
      ),
    SLOW,
  );

  it(
    "a replaced %MapIteratorPrototype%.next runs on the iterator a for-of creates",
    () =>
      agreesWithNode(
        `var out = "";
var m = new Map([[1, 2]]);
var p = Object.getPrototypeOf(m.entries());
var next = p.next;
p.next = function () { var r = next.call(this); if (!r.done) r.value = r.value[0] * 10; return r; };
for (var x of m) out += x;`,
        true,
        undefined,
        freshRealmOut,
      ),
    SLOW,
  );

  it(
    "a collection program keeps a certain miss of a key no object has",
    () =>
      agreesWithNode(
        `var out = "";
var m = new Map();
var o = { a: 1 };
out += ("next" in o) + "," + ("a" in o) + "," + m.size;`,
      ),
    SLOW,
  );
});
