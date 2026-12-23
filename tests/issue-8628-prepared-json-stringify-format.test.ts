// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8628) JSON.stringify with a replacer and a space on the Prepared path, each against node. Not compared: a space
// between 0 and 1, which gives no gap (§25.5.2 step 6) but line breaks in V8.
import { afterEach, describe, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterEach(yieldToRpc);

const PRELUDE = `
var log = [];
function note(name, make) { try { log.push(name + ":" + make()); } catch (e) { log.push(name + "!" + e.name + (e.message === "x" ? "x" : "")); } }
var data = { b: [1, "two", null, undefined, {}, [], [[3]]], a: { c: true, d: undefined, e: function () {} }, "1": "one" };
`;
const agrees = (body: string) => agreesWithNode(`${PRELUDE}${body}\nvar out = log.join("\\n");`, true, runnerOptions());

describe("#8628 JSON.stringify with a replacer and a space", { timeout: 300_000 }, () => {
  it("reads the space: numbers, strings and their objects, at most ten units; an empty container stays on its line", () =>
    agrees(`
note("space2", function () { return JSON.stringify(data, null, 2); });
note("spaces", function () { return [0, 1, 1.9, 10, 11, 99, -1, NaN, Infinity, "", "\\t", "--", "0123456789ab", null, undefined, true, {}, [], new Number(2), new String("ab"), new Boolean(true)].map(function (s) { return JSON.stringify([1, { a: 2 }], null, s); }).join("|"); });
note("empty", function () { return JSON.stringify([[], {}, { a: undefined }], null, 4); });
note("quote", function () { return JSON.stringify({ "a\\"\\n": "\\u2028\\ud800" }, null, "\\""); });
note("spthrow", function () { var sp = new String("x"); sp.toString = function () { throw new Error("x"); }; return JSON.stringify(1, null, sp); });
note("undef", function () { return [JSON.stringify(undefined, null, 2), JSON.stringify(function () {}, ["a"])].join(); });
`));

  it("reads a list as the names to serialize, each once, and ignores what gives no name", () =>
    agrees(`
note("list", function () { return JSON.stringify(data, ["a", "c", 1, "a", new String("b"), new Number(1), true, null, undefined, {}, ["c"]]); });
note("listspace", function () { return JSON.stringify({ x: { y: 1, x: 2 }, y: [{ x: 3, z: 4 }] }, ["y", "x"], "*"); });
note("listempty", function () { return JSON.stringify({ a: 1, b: [1, { c: 2 }] }, []); });
note("listhole", function () { return JSON.stringify({ a: 1, undefined: 2 }, [, "a"]); });
note("listmissing", function () { return JSON.stringify({ a: 1 }, ["zz", "a"]); });
note("numobj", function () { var n = new Number(7); n.toString = function () { return "k"; }; n.valueOf = function () { throw new Error("x"); }; return JSON.stringify({ k: 1, 7: 2 }, [n]); });
note("numkeys", function () { return JSON.stringify({ "0": 0, "-4": 2, "0.3": 3, NaN: 5, "-Infinity": 6 }, [-0, -4, 0.3, NaN, -Infinity]); });
note("notlist", function () { return [{}, 1, "a", true, new String("a"), { length: 1, 0: "a" }].map(function (r) { return JSON.stringify({ b: 1 }, r); }).join(); });
note("proto", function () { return JSON.stringify(Object.create({ a: 1 }), ["a"]); });
`));

  it("calls a function on the holder after toJSON, and serializes its answer", () =>
    agrees(`
note("fn", function () { var calls = []; var o = { a: [1, { b: 2 }], c: "x" }; var r = JSON.stringify(o, function (k, v) { calls.push(k + "/" + typeof this + "/" + (Array.isArray(this) ? "A" : Object.keys(this).join())); return v; }); return r + calls.join(";"); });
note("fnroot", function () { var h; JSON.stringify(5, function (k, v) { h = [k === "", this[""] === 5, Object.keys(this).length, Object.getPrototypeOf(this) === Object.prototype]; }); return h.join(); });
note("fnundef", function () { return [JSON.stringify({ a: 1, b: 2 }, function (k, v) { return k === "a" ? undefined : v; }), JSON.stringify([1, 2], function (k, v) { return k === "0" ? undefined : v; }), JSON.stringify(1, function () {})].join(); });
note("fnfn", function () { return JSON.stringify({ a: function () {}, b: undefined }, function (k, v) { return v === undefined || typeof v === "function" ? "f" : v; }, 1); });
note("fnjson", function () { return JSON.stringify({ a: { toJSON: function (k) { return "J" + k; } } }, function (k, v) { return typeof v === "string" ? v + "R" : v; }); });
note("fnwrap", function () { return JSON.stringify({ a: 1, b: 2 }, function (k, v) { return k === "a" ? new Number(8) : k === "b" ? new String("s") : v; }); });
note("fnthrow", function () { return JSON.stringify({ a: 1 }, function (k, v) { if (k) throw new Error("x"); return v; }); });
note("cycle", function () { var o = {}; o.o = o; return JSON.stringify(o, function (k, v) { return v; }, 2); });
note("cyclefn", function () { var n = 0; return JSON.stringify({}, function () { n++; if (n > 3) return 1; return { n: 1 }; }); });
note("delete", function () { var o = { get a() { delete this.b; return 1; }, b: 2 }; return JSON.stringify(o, function (k, v) { return k === "b" ? String(v) : v; }); });
`));

  it("writes a raw JSON object's text through a replacer, a list and a space", () =>
    agrees(`
note("list", function () { return JSON.stringify({ a: JSON.rawJSON("1e3"), b: JSON.rawJSON("2") }, ["a"], 2); });
note("answer", function () { return JSON.stringify([1, { a: 2 }], function (k, v) { return v === 2 ? JSON.rawJSON('"r"') : v; }, "-"); });
note("holder", function () { var seen = []; JSON.stringify([JSON.rawJSON("7")], function (k, v) { seen.push(k + JSON.isRawJSON(v)); return v; }); return seen; });
note("space", function () { return JSON.stringify([1], null, JSON.rawJSON("3")); });
`));

  it("reads the list, then the space, then the value, and is a function value", () =>
    agrees(`
note("order", function () { var l = []; var rep = { get length() { l.push("len"); return 0; } }; var sp = new Number(1); sp.valueOf = function () { l.push("space"); return 3; }; var v = { toJSON: function () { l.push("json"); return [1]; } }; var a = ["a"]; Object.defineProperty(a, "0", { get: function () { l.push("0"); return "a"; } }); var r = JSON.stringify(v, a, sp); return r + l.join(); });
note("value", function () { var s = JSON.stringify; return s({ a: [1] }, null, 1) + s({ a: 1 }, ["b"]) + s.call(null, [2], undefined, "x") + s.apply(null, [[1], function (k, v) { return v; }, "y"]) + s(); });
note("map", function () { return [[1], [2]].map(JSON.stringify).join(); });
`));

  it("takes a proxy as either replacer, and ignores one as the space or in a list", () =>
    agrees(`
note("fn", function () { return JSON.stringify({ a: 1 }, new Proxy(function (k, v) { return k ? v + 1 : v; }, {})); });
note("list", function () { return JSON.stringify({ a: 1, b: { a: 3, b: 4 } }, new Proxy(["b"], {})); });
note("space", function () { return JSON.stringify([1], null, new Proxy(new Number(3), {})); });
note("element", function () { return JSON.stringify({ a: 1 }, [new Proxy({}, {}), new Proxy([], {}), new Proxy(function () {}, {}), "a"]); });
note("trap", function () { var seen = []; JSON.stringify({}, new Proxy(["b"], { get: function (t, k) { seen.push(String(k)); return t[k]; } })); return seen; });
`));

  it("reads a listed name as a computed member: an inherited one, or the abort where the realm does not hold it", async () => {
    await agrees(`
note("inherited", function () { return JSON.stringify(new TypeError("m"), ["name", "message", "zz"]); });
note("null", function () { var o = Object.create(null); o.a = 1; return JSON.stringify(o, ["a", "__proto__", "toString"]); });
note("own", function () { return JSON.stringify(JSON.parse('{"__proto__":3}'), ["__proto__"]); });
`);
    for (const call of [
      'JSON.stringify({ a: 1 }, ["__proto__", "a"]);',
      'JSON.stringify(new Error("b"), ["st" + "ack"]);',
    ])
      await abortsAtRunTime(
        call,
        runnerOptions(),
        "a computed string key the receiver's chain lacks: it may name a built-in member the realm did not hold",
      );
  });
});
