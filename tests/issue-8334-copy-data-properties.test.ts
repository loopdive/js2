// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("an object spread copies own enumerable properties in order and skips primitives", async () => {
  await agreesWithNode(
    `
    var log = "";
    var s = Symbol("s");
    var src = { a: 1, get b() { log += "g"; return 2; }, [s]: 3 };
    Object.defineProperty(src, "hidden", { value: 9, enumerable: false });
    var o = { z: 0, ...src, a: 7, ...null, ...undefined, ...5, ...true };
    var out = Object.keys(o).join() + "|" + o.a + o.b + o[s] + "|" + log + "|" + ("hidden" in o);
    var copied = Object.getOwnPropertyDescriptor(o, "b");
    out += "|" + copied.writable + copied.enumerable + copied.configurable + (copied.get === undefined);
    // CreateDataProperty defines: a setter on the prototype chain or an earlier accessor is not called.
    Object.defineProperty(Object.prototype, "q", { set: function () { log += "setter"; }, configurable: true });
    var defined = { set a(v) { log += "own"; }, ...{ a: 1, q: 2 } };
    out += "|" + defined.a + defined.q + log;
    delete Object.prototype.q;
  `,
    true,
    runnerOptions(),
  );
}, 180000);

it("an object rest element takes the keys its pattern did not read, in every pattern position", async () => {
  await agreesWithNode(
    `
    var k = "c";
    var { a, [k]: c, 1: one, ...rest } = { a: 1, b: 2, c: 3, d: 4, 1: 5, 2: 6 };
    var out = a + "|" + c + one + "|" + Object.keys(rest).join();
    var r2;
    ({ b: a, ...r2 } = { a: 1, b: 2, e: 5 });
    out += "|" + a + Object.keys(r2).join();
    var holder = {};
    ({ ...holder.inner } = { m: 1 });
    out += "|" + holder.inner.m;
    function f({ x, ...others }) { return x + ":" + Object.keys(others).join(); }
    out += "|" + f({ x: 1, y: 2, w: 3 });
    class C { m({ p, ...q }) { return p + Object.keys(q).join(); } static s([{ ...all }]) { return all.v; } }
    out += "|" + new C().m({ p: 1, t: 2 }) + C.s([{ v: 8 }]);
    for (var { h, ...tail } of [{ h: 1, i: 2 }]) out += "|" + h + Object.keys(tail).join();
    var { ...nested } = { deep: { ...{ n: 1 } } };
    out += "|" + nested.deep.n + (Object.getPrototypeOf(nested) === Object.prototype);
    try { var { ...none } = null; } catch (e) { out += "|" + (e instanceof TypeError); }
  `,
    true,
    runnerOptions(),
  );
}, 180000);

it("a computed key is converted once, where it is evaluated, with or without a rest", async () => {
  await agreesWithNode(
    `
    var log = "";
    var key = { toString() { log += "K"; return "a"; } };
    var holder = {};
    function target() { log += "T"; return holder; }
    ({ [key]: target().x } = { a: 1 });
    var { [key]: v, ...rest } = { a: 2, b: 3 };
    var out = log + "|" + holder.x + v + Object.keys(rest).join();
  `,
    true,
    runnerOptions(),
  );
}, 180000);

it("a primitive computed key reads a primitive source as it did without the conversion", async () => {
  await agreesWithNode(
    `
    var { [1]: b = 9 } = "x";
    var out = "" + b;
    for (var { [2]: c = "-" } of ["ab", "cde"]) out += c;
    function first({ [0]: a = "none" }) { return a; }
    out += first("") + first("q") + first([]) + first({});
    var { [3]: d = 9 } = 5;
    function at(key, source) { var { [key]: v = "-" } = source; return v; }
    out += d + at(1, "xy") + at(5, "xy") + at("length", "xy") + at(true, { true: 1 });
    var { [1]: w, [true]: t, ...rest } = { 1: 4, true: 5, c: 6 };
    out += w + "" + t + Object.keys(rest).join();
  `,
    true,
    runnerOptions(),
  );
}, 180000);

it("a generator converts a pattern's computed key once, also across a yield before the rest", async () => {
  await agreesWithNode(
    `
    var n = 0;
    var once = { toString() { n++; return "x"; } };
    function* plain() { var { [once]: a } = { x: 1 }; return a; }
    var out = plain().next().value + "|" + n;
    var m = 0;
    var changing = { toString() { return m++ ? "y" : "x"; } };
    function* suspended() { var { [changing]: a, b = yield 1, ...r } = { x: 1, y: 2 }; return a + Object.keys(r).join(); }
    var run = suspended();
    run.next();
    out += "|" + run.next("y").value + "|" + m;
  `,
    true,
    runnerOptions(),
  );
}, 180000);

it("symbol keys, a null-prototype source and an own __proto__ key are copied as data properties", async () => {
  await agreesWithNode(
    `
    var s = Symbol("s");
    var { a, ...rest } = { a: 1, [s]: 2, b: 3 };
    var out = Object.keys(rest).join() + rest[s];
    var bare = Object.create(null);
    bare.x = 1;
    bare.y = 2;
    var { x, ...others } = bare;
    var copy = { ...bare };
    out += "|" + Object.keys(copy).join() + Object.keys(others).join() + (Object.getPrototypeOf(copy) === Object.prototype);
    var named = { ...JSON.parse('{"__proto__": 5, "a": 1}') };
    out += "|" + Object.keys(named).join() + (Object.getPrototypeOf(named) === Object.prototype);
    out += Object.prototype.hasOwnProperty.call(named, "__proto__");
  `,
    true,
    runnerOptions(),
  );
}, 180000);

it("a spread is no typed flow: its operand is read as a dynamic value where the literal has a type", async () => {
  await agreesWithNode(
    `
    var src = { a: 5 };
    var target = { a: 1, b: 2 };
    target = { ...src, b: 3 };
    var make = function () { return { ...src }; };
    var out = target.a + "" + target.b + make().a;
  `,
    true,
    runnerOptions(),
  );
}, 180000);

it("an arguments object is a source in a program that holds Symbol", async () => {
  await agreesWithNode(
    `
    var held = Symbol.iterator;
    function f() {
      var copy = { ...arguments };
      var { 0: first, ...rest } = arguments;
      return Object.keys(copy).join() + first + Object.keys(rest).join();
    }
    var out = f(5, 6);
  `,
    true,
    runnerOptions(),
  );
}, 180000);

it("a string source copies its indices from a String object, and an empty string nothing", async () => {
  await agreesWithNode(
    `
    var name = "";
    var o = { ...new String("ab"), ..."cd", ...name, id: 1, ...(name && { name }) };
    var out = Object.keys(o).join() + o[0] + o[1];
  `,
    true,
    runnerOptions(),
  );
  await agreesWithNode(`var none = { ..."" }; var out = String(Object.keys(none).length);`, true, runnerOptions());
  await expect(
    abortsAtRunTime(
      `var o = { ..."ab" };`,
      { ...runnerOptions(), deferTopLevelInit: true },
      "CopyDataProperties of a string in a program without String objects",
    ),
  ).resolves.toBeDefined();
}, 360000);

it("a typed array's own keys abort, instead of answering an empty list: spread, rest and Reflect.ownKeys", async () => {
  for (const read of ["var o = { ...t };", "var { ...r } = t;", "var keys = Reflect.ownKeys(t);"])
    await abortsAtRunTime(`var t = new Uint8Array([5, 6]); ${read}`, runnerOptions());
  await agreesWithNode(
    `
    var t = new Uint8Array([5, 6]);
    var { a, ...rest } = { a: 1, b: t[0], c: t.length };
    var out = Object.keys({ ...rest }).join() + rest.b + rest.c;
  `,
    true,
    runnerOptions(),
  );
}, 360000);
