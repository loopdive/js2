// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

/** Before each program: `source` is an iterable of `items` that logs its protocol, `failure` names what a call throws. */
const PRELUDE = `
  var out = [], log = [];
  function source(items) {
    var at = 0;
    return {
      [Symbol.iterator]() {
        log.push("iterator");
        return {
          next() { log.push("next"); return { done: at >= items.length, value: items[at++] }; },
          return() { log.push("return"); return {}; },
        };
      },
    };
  }
  function failure(f) { try { f(); out.push("no error"); } catch (e) { out.push(e.name || String(e)); } }
`;
const agrees = (source: string) =>
  agreesWithNode(`${PRELUDE}${source}\nout = out.join(" ") + " " + log.join();`, true, runnerOptions(), freshRealmOut);

it("Object.fromEntries defines a property for each entry, the last one of a key wins", async () => {
  await agrees(`
    var o = Object.fromEntries([["b", 1], ["a", 2], [1, "one"], ["b", 3], [null, 4]]);
    out.push(Object.keys(o).join(), o.b, o.a, o[1], o["null"], Object.getPrototypeOf(o) === Object.prototype);
    var d = Object.getOwnPropertyDescriptor(o, "a"); out.push(d.writable, d.enumerable, d.configurable);
    var s = Symbol("s"), p = Object.fromEntries([[s, 5], ["__proto__", 6]]);
    out.push(p[s], Object.getOwnPropertyNames(p).join(), Object.getPrototypeOf(p) === Object.prototype);
    out.push(Object.keys(Object.fromEntries([])).length, Object.fromEntries.length, Object.fromEntries.name);
    var from = Object.fromEntries; out.push(from([["k", "v"]]).k);
    out.push(Object.fromEntries(new Map([["m", 7]])).m);
  `);
}, 600_000);

// A throwing `next` has no `return` to log here: V8 calls it, against §7.4.8 (test262's
// `fromEntries/iterator-not-closed-for-throwing-next.js` covers it).
it("Object.fromEntries reads key, value, then converts the key, and closes the iterator where a step throws", async () => {
  await agrees(`
    var entry = { get 0() { log.push("0"); return { toString() { log.push("key"); return "k"; } }; }, get 1() { log.push("1"); return 8; } };
    out.push(Object.fromEntries(source([entry])).k);
    failure(function () { Object.fromEntries(source(["ab"])); });
    failure(function () { Object.fromEntries(source([null])); });
    failure(function () { Object.fromEntries(source([{ get 0() { throw "zero"; } }])); });
    failure(function () { Object.fromEntries(source([{ 0: { toString() { throw "text"; } } }])); });
    failure(function () { Object.fromEntries({ [Symbol.iterator]() { return { next() { throw "next"; } }; } }); });
    for (var bad of [undefined, null, 5, {}]) failure(function () { Object.fromEntries(bad); });
    failure(function () { Object.fromEntries(); });
  `);
}, 600_000);

it("Object.groupBy keeps the order of the groups and of their values", async () => {
  await agrees(`
    var o = Object.groupBy([1, 2, 3, 4, 5], function (v, i) { log.push(v + "@" + i + arguments.length); return v % 2 ? "odd" : "even"; });
    out.push(Object.getPrototypeOf(o) === null, Object.keys(o).join(), o.odd.join(), o.even.join(), Array.isArray(o.odd));
    var d = Object.getOwnPropertyDescriptor(o, "odd"); out.push(d.writable, d.enumerable, d.configurable);
    var s = Symbol("s"), keys = ["b", 2, s, 1, undefined, "__proto__", "toString"];
    var g = Object.groupBy(keys, function (k) { return k; });
    out.push(Object.getOwnPropertyNames(g).join(), g[s].length, g.__proto__.length, g.toString.length);
    out.push(Object.keys(Object.groupBy([], function () { throw "called"; })).length, Object.groupBy.name, Object.groupBy.length);
    var by = Object.groupBy; out.push(by([1], function () { return "x"; }).x.length);
  `);
}, 600_000);

it("Object.groupBy converts each key once, and closes the iterator where the callback or the key throws", async () => {
  await agrees(`
    out.push(Object.groupBy(source([1, 2]), function () { return { toString() { log.push("key"); return "k"; } }; }).k.join());
    failure(function () { Object.groupBy(source([1, 2]), function () { throw "callback"; }); });
    failure(function () { Object.groupBy(source([1, 2]), function () { return { toString() { throw "text"; } }; }); });
    for (var bad of [undefined, null, "f", {}]) failure(function () { Object.groupBy(source([1]), bad); });
    for (var items of [undefined, null, 5, {}]) failure(function () { Object.groupBy(items, function () { return 1; }); });
  `);
}, 600_000);

it("the constructors of Map and WeakMap still add the entries of an iterable", async () => {
  await agrees(`
    var m = new Map(source([["a", 1], ["b", 2], ["a", 3]])); out.push(m.size, m.get("a"));
    failure(function () { new Map(source([["a", 1], 5])); });
    var k = {}; out.push(new WeakMap([[k, 9]]).get(k), new Set(source([1, 1, 2])).size);
  `);
}, 600_000);

it.each([
  ["a string", `"s:" + g`],
  ["a number", `+g`],
  ["a comparison", `g == "x"`],
  ["a property key", `({})[g]`],
  ["a template", "`${g}`"],
])(
  "the groups of Object.groupBy have no prototype to convert to %s with",
  async (_to, conversion) => {
    const program = `var g = Object.groupBy(["x"], function (k) { return k; }), out;
    try { out = "" + (${conversion}); } catch (e) { out = e.name; }`;
    await agreesWithNode(program, true, runnerOptions(), freshRealmOut);
  },
  600_000,
);

it("both read the characters of a string", async () => {
  await agrees(`
    var g = Object.groupBy("ab\u{1F600}a", function (c) { return c; }); out.push(Object.keys(g).length, g.a.length);
    out.push(Object.keys(Object.fromEntries("")).length);
    failure(function () { Object.fromEntries("ab"); });
  `);
}, 600_000);
