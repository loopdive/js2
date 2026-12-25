// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (source: string) =>
  agreesWithNode(`var out = [];\n${source}\nout = out.join(" ");`, true, runnerOptions(), freshRealmOut);

it("Map.groupBy keeps the order of the groups and of their values", async () => {
  await agrees(`
    var m = Map.groupBy([1, 2, 3, 4, 5], function (v, i) { return arguments.length + (v % 2 ? "odd" : "even"); });
    out.push(m instanceof Map, m.size, [...m.keys()].join(), m.get("2odd").join(), Array.isArray(m.get("2even")));
    out.push(Map.groupBy([], function () { throw "called"; }).size, Map.groupBy.name, Map.groupBy.length);
    out.push([...Map.groupBy("a\u{1F600}a", function (c) { return c; }).values()].map(function (g) { return g.length; }).join());
    var by = Map.groupBy; out.push(by(new Set([7]), function () { return "x"; }).get("x")[0]);
  `);
}, 600_000);

it("Map.groupBy keeps a key as it is, but -0 as +0", async () => {
  await agrees(`
    var object = {}, converted = 0;
    object.toString = function () { converted++; return "object"; };
    var m = Map.groupBy([0, -0, NaN, NaN, "0", object, object, undefined], function (k) { return k; });
    out.push(m.size, 1 / [...m.keys()][0], m.get(0).length, m.get(NaN).length, m.get("0").length, m.get(object).length);
    out.push(m.get(undefined).length, converted, 1 / m.get(0)[1]);
  `);
}, 600_000);

it("Map.groupBy adds its groups without Map.prototype.set and closes the iterator where the callback throws", async () => {
  await agrees(`
    function failure(f) { try { f(); out.push("no error"); } catch (e) { out.push(e.name || String(e)); } }
    var closed = 0;
    var items = { [Symbol.iterator]() { return { next() { return { done: false, value: 1 }; }, return() { closed++; return {}; } }; } };
    failure(function () { Map.groupBy(items, function () { throw "callback"; }); });
    out.push(closed);
    for (var bad of [undefined, null, 5, {}]) failure(function () { Map.groupBy(bad, function () {}); });
    for (var fn of [undefined, null, "f", {}]) failure(function () { Map.groupBy([], fn); });
    Map.prototype.set = function () { throw "set"; };
    out.push(Map.groupBy([1], String).get("1").length);
    var d = Object.getOwnPropertyDescriptor(Map, "groupBy"); out.push(d.writable, d.enumerable, d.configurable);
  `);
}, 600_000);
