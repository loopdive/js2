// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10737) The read of a Map's or a Set's method asks the object's prototype first, which must find what the ordinary
 * read finds, however the program changed the object. Each program runs compiled and in Node.
 */
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const USE = `function use(c) { try { return c.has("a") + " " + c.has("b"); } catch (e) { return e.constructor.name; } }`;
const MAP = `var m = new Map([["a", 1]]); ${USE}`;

/** What the objects find where nothing changes that. */
const KEPT: Readonly<Record<string, string>> = {
  "a Map, a Set and their weak kin": `${MAP} var o = {}; print(use(m)); print(use(new Set(["b"])));
    print(new WeakMap([[o, 1]]).has(o)); print(new WeakSet([o]).has(o)); print(new Set([1, 2]).add(3).size);`,
  "every kind of call": `${MAP} m.set("b", 2).set("c", 3); print(m.get("b")); print(m.delete("a")); print(use(m));
    m.forEach(function (v, k) { print(k + v); }); for (var k of m.keys()) print(k); for (var v of m.values()) print(v);
    for (var e of m.entries()) print(e.join()); m.clear(); print(m.size); for (var s of new Set([4]).keys()) print(s);`,
  "a receiver of many kinds": `${MAP} print(use({})); print(use(null)); print(use(undefined)); print(use(1));
    print(use("a")); print(use([])); print(use(function () {})); print(use(m));`,
  "a method called on another object": `${MAP} print(use(m)); try { Map.prototype.has.call(new Set(), 1); } catch (e) { print(e.constructor.name); }`,
  "a subclass without the method": `${MAP} class M extends Map { twice(k) { return this.get(k) * 2; } }
    var x = new M([["a", 4]]); print(use(x)); print(x.twice("a"));`,
  "a subclass with the method": `${MAP} class M extends Map { has(k) { return "own " + k; } } print(use(new M())); print(use(m));`,
  "a class with a method of the name": `${MAP} class Bag { has(k) { return k === "b"; } } print(use(new Bag())); print(use(m));`,
  "an object literal with the method": `${MAP} print(use({ has: function (k) { return "lit " + k; } })); print(use(m));`,
  "an object that inherits from a Map": `${MAP} print(use(Object.create(m))); print(use(Object.create(Map.prototype)));`,
  "a function read once and called later": `${MAP} var f = m.has; print(f.call(m, "a")); try { f("a"); } catch (e) { print(e.constructor.name); }`,
  "arguments that run code": `${MAP} print(m.set((print("k"), "x"), (print("v"), 5)).get("x"));
    print(m.has((m.delete("a"), "a")));`,
  "a key of NaN and of minus zero": `var m = new Map([[NaN, 1], [-0, 2]]); print(m.has(NaN)); print(m.get(0)); print(1 / m.keys().next().value);`,
};

/** The ways of a program to give a Map another method. */
const CHANGED: Readonly<Record<string, string>> = {
  "a property of the Map itself": `${MAP} m.has = function (k) { return "own " + k; }; print(use(m)); print(use(new Map()));`,
  "a property under a computed key": `${MAP} m[["h", "as"].join("")] = function () { return 7; }; print(use(m));`,
  "a property that is defined": `${MAP} Object.defineProperty(m, "h" + "as", { value: function () { return 8; } }); print(use(m));`,
  "a property that is copied": `${MAP} var from = {}; from[["h", "as"].join("")] = function () { return 9; };
    Object.assign(m, from); print(use(m));`,
  "a property from a parsed text": `${MAP} Object.assign(m, JSON.parse('{"h' + 'as": 5}')); print(use(m));`,
  "another function in the prototype": `${MAP} Map.prototype.has = function (k) { return "new " + k; }; print(use(m));`,
  "another function under a computed key": `${MAP} var p = Map.prototype; p[String.fromCharCode(104, 97, 115)] = function () { return 3; }; print(use(m));`,
  "a method that is deleted": `${MAP} delete Map.prototype.has; print(use(m)); print(use(new Set()));`,
  "a method that is deleted under a computed key": `${MAP} delete Map.prototype[String.fromCharCode(104, 97, 115)]; print(use(m));`,
  "another prototype": `${MAP} Object.setPrototypeOf(m, Set.prototype); print(use(m));`,
  "another prototype through `__proto__`": `${MAP} m.__proto__ = {}; print(use(m));`,
  "a prototype from another constructor": `${MAP} function F() {} print(use(Reflect.construct(Map, [], F)));
    print(use(Reflect.construct(Map, [], Set))); print(use(m));`,
  "a proxy of a Map": `${MAP} print(use(new Proxy(m, {}))); print(use(new Proxy(m, { get: function () { return function () { return 6; }; } })));`,
  "a property that is deleted again": `${MAP} m.has = function () { return 1; }; m.other = 2; print(use(m));
    delete m.has; print(use(m)); delete m.other; print(use(m));`,
  "a getter": `${MAP} Object.defineProperty(Map.prototype, "has", { get: function () { print("got"); return function () { return this === m; }; } });
    print(use(m));`,
  "a getter under a computed key": `${MAP} m["__define" + "Getter__"]("h" + "as", function () { return function () { return 4; }; });
    print(use(m));`,
  "a getter of the prototype under a computed key": `${MAP}
    Map.prototype["__define" + "Getter__"]("h" + "as", function () { return function () { return this === m; }; }); print(use(m));`,
  "a function taken from a descriptor": `${MAP}
    Object.getOwnPropertyDescriptor(Object, "defineProperty").value(m, "h" + "as", { value: function () { return 5; } }); print(use(m));`,
  "a function taken by destructuring": `${MAP} var d; ({ fromEntries: d } = Object); Object.assign(m, d([["h" + "as", 1]])); print(use(m));`,
  "the names of groups": `${MAP} Object.assign(m, Object.groupBy([1], function () { return "h" + "as"; })); print(use(m)); print(use(new Set(["a"])));`,
  "the names of groups in the prototype": `${MAP} Object.assign(Map.prototype, Object.groupBy([1], function () { return "h" + "as"; }));
    print(use(m)); print(use(new Set(["a"])));`,
  "the names of groups in a subclass": `${MAP} class M extends Map {}
    Object.assign(M.prototype, Object.groupBy([1], function () { return "h" + "as"; })); print(use(new M([["a", 1]]))); print(use(m));`,
  "the groups of a match": `${MAP} Object.assign(m, "x".match(new RegExp("(?<h" + "as>.)")).groups); print(use(m));`,
  "the groups of a replacement": `${MAP}
    "x".replace(/(?<has>.)/, function () { Object.assign(m, arguments[arguments.length - 1]); return ""; }); print(use(m));`,
  "a WeakSet with a property": `var o = {}; var m = new WeakSet([o]); Object.assign(m, Object.groupBy([1], function () { return "h" + "as"; }));
    try { print(m.has(o)); } catch (e) { print(e.constructor.name); }`,
  "code made from a text": `${MAP} Function("Map.prototype.has = function () { return 2; }")(); print(use(m));`,
};

describe("a method called on a Map or a Set is the one that the object finds", () => {
  for (const [name, program] of Object.entries(KEPT))
    it(name, () => printsAsNode(`${program} print("end");`, ["wasmgc", "linear"]), 60_000);
  for (const [name, program] of Object.entries(CHANGED))
    it(name, () => printsAsNode(`${program} print("end");`), 60_000);

  it("asks the prototype first only where the program has collections", async () => {
    const asks = async (receiver: string) => {
      const result = await compileAfterRpc(`${USE} use(${receiver});`, { ...runnerOptions(), emitWat: true });
      expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
      const probe = result.wat.split("(func $").find((text) => text.includes("js.object.try-read-collection-method"));
      // A probe that never answers has no `return`.
      return probe !== undefined && /\breturn\b/.test(probe);
    };
    expect(await asks("new Map()")).toBe(true);
    expect(await asks("{ has: function () { return 1; } }")).toBe(false);
  }, 60_000);
});
