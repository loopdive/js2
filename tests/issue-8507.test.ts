// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);
const SLOW = 900000;

it(
  "Object.entries and Object.values walk the keys once and ask each property when its turn comes",
  async () => {
    await agrees(`
    var log = "";
    var o = {
      get a() { log += "a"; delete o.b; Object.defineProperty(o, "c", { enumerable: false }); o.late = 1; return 1; },
      b: 2, c: 3, 2: "two", 1: "one"
    };
    var out = Object.entries(o).join("|") + log + Object.values({ get x() { log += "x"; return 5; } }).join() + log;
    var stop = { get a() { throw new RangeError("stop"); }, b: 1 };
    try { Object.values(stop); } catch (e) { out += e.message; }
    var s = Symbol("s"), keyed = { a: 1 };
    keyed[s] = 2;
    out += Object.values(keyed).join();
  `);
  },
  SLOW,
);

it(
  "each entry is a new Array, and the answer has Array.prototype's methods",
  async () => {
    await agrees(`
    var o = { b: 2, a: 1 }, out = "";
    for (const [k, v] of Object.entries(o)) out += k + v;
    out += Object.entries(o).map(([k, v]) => k + v).join("-") + Object.values(o).join("-");
    var one = Object.entries(o)[0], two = Object.entries(o)[0];
    out += (one === two) + "" + Array.isArray(one) + one.length;
  `);
  },
  SLOW,
);

it(
  "needs no other array in the program",
  async () => {
    await agrees(`var out = Object.entries({ b: 2, a: 1 }).map(function (e) { return e[0]; }).join("-");`);
  },
  SLOW,
);

it(
  "arrays, primitives and the calls through a value",
  async () => {
    await agrees(`
    var list = [7, 8];
    list.x = 9;
    var out = Object.entries(list).join("|") + Object.values(5).length + Object.entries(true).length;
    try { Object.values(null); } catch (e) { out += e.name; }
    try { Object.entries(undefined); } catch (e) { out += e.name; }
    var values = Object.values, entries = Object.entries;
    out += values({ a: 1 }).join() + entries.call(null, { b: 2 }).join();
    out += values.length + values.name + entries.name + entries.length;
    try { values(); } catch (e) { out += e.name; }
    out += [{ a: 1 }, { b: 5 }].map(Object.values).join(";");
  `);
  },
  SLOW,
);

it(
  "a string answers its code units, in a program without String objects",
  async () => {
    await agrees(`
    function list(v) { return Object.entries(v).join("|") + Object.values(v).join("-"); }
    var out = Object.values("a\\uD83D\\uDE00c").length + Object.entries("ab").join("|") + list("") + list("xy") + list({ a: 1 });
  `);
  },
  SLOW,
);

it(
  "a proxy lists its properties by its traps",
  async () => {
    await agrees(`
    var log = "";
    var target = { a: 1, b: 2 };
    target[Symbol.iterator] = 3;
    var traced = new Proxy(target, {
      ownKeys: function (t) { log += "k"; return Reflect.ownKeys(t); },
      getOwnPropertyDescriptor: function (t, k) { log += "d" + String(k); return Reflect.getOwnPropertyDescriptor(t, k); },
      get: function (t, k) { log += "g" + String(k); return t[k]; },
    });
    var out = Object.entries(traced).join("|") + Object.values(new Proxy({ x: 5 }, {})).join("|") + log;
    log = "";
    out += Object.keys({ ...traced }).join() + Object.values(Object.assign({}, traced)).join() + log;
  `);
  },
  SLOW,
);

it(
  "a spread, an object rest and Object.assign read a string's code units too",
  async () => {
    await agrees(`
    function copy(v) { return Object.entries({ ...v }).join("|") + Object.entries(Object.assign({ 0: "z" }, v)).join("|"); }
    var out = copy("ab") + copy("") + copy({ a: 1 }) + copy(5) + copy(null) + copy([7]);
    var { 1: one, ...rest } = "abc";
    out += one + Object.entries(rest).join("|");
    var seen = "", target = { set 0(v) { seen += v; } };
    Object.assign(target, "xy");
    out += seen + target[1];
  `);
  },
  SLOW,
);

it.each(["Object.entries(b)", "Object.keys(b)", "Object.getOwnPropertyNames(b)", "Object.assign({}, b)", "({ ...b })"])(
  "%s of a typed array aborts",
  async (list) => {
    await abortsAtRunTime(`var b = new Uint8Array([1, 2]); ${list};`, runnerOptions());
  },
  SLOW,
);

it(
  "other objects keep their keys in a program with typed arrays",
  async () => {
    await agrees(`
    function f() {}
    f.x = 1;
    var out = new Uint8Array([1, 2]).length + Object.entries(f).join() + Object.values([3]).join() + Object.keys({ a: 1 }).join();
  `);
  },
  SLOW,
);
