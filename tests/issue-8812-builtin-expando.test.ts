// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8812 — a member the program itself puts on a built-in constructor is an ordinary property of that function object.
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { constructorOwnMisses } from "../src/runtime/contracts/realm-own-misses.js";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  refusal,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

describe("#8812: a program's own static on a built-in constructor", () => {
  it(
    "is called with the constructor as `this`, as Object.extend",
    () =>
      agrees(`
      var out = "";
      Object.extend = function (destination, source) {
        out += this === Object;
        for (var property in source) destination[property] = source[property];
        return destination;
      };
      function Base() { this.y = 1; }
      function Derived() { this.x = 5; }
      Derived.prototype = Object.extend(new Base(), { z: 2, sum: function () { return this.x + this.y + this.z; } });
      out += new Derived().sum() + "," + Object.extend.length + Object["extend"]({}, { q: 7 }).q;
      out += Object.keys({ a: 1, b: 2 }).join() + (Object.create(null) instanceof Object);
    `),
    SLOW,
  );

  it(
    "is absent until it is written, later or in a branch, and a call of it throws a TypeError",
    () =>
      agrees(`
      var out = "";
      function attempt(f) { try { return String(f()); } catch (error) { return error.name; } }
      out += typeof Object.extend + ("extend" in Object) + Object.hasOwnProperty("extend");
      out += attempt(function () { return Object.extend({}); }) + attempt(function () { return Array.nope(1); });
      out += attempt(function () { return new Date.nope(); }) + String(Map.nope);
      function install(wanted) { if (wanted) Object.extend = function (o) { o.done = true; return o; }; }
      install(false);
      out += attempt(function () { return Object.extend({}).done; });
      install(true);
      out += attempt(function () { return Object.extend({}).done; });
      delete Object.extend;
      out += attempt(function () { return Object.extend({}).done; });
    `),
    SLOW,
  );

  it(
    "is written, updated, listed, defined and deleted on every kind of constructor",
    () =>
      agrees(`
      var out = "";
      String.k = 1; Number.k = "n"; Boolean.k = null; Function.k = 4; Date.k = 5; RegExp.k = 6; Array.k = 7; Set.k = 8; Int8Array.k = 9;
      out += [String.k, Number.k, Boolean.k, Function.k, Date.k, RegExp.k, Array.k, Set.k, Int8Array.k, Uint8Array.k].join();
      out += delete String.k; out += String.k + String(Number.hasOwnProperty("k")) + Object.keys(Number);
      Number.k += "x"; Number.c = 1; Number.c++; out += Number.k + Number.c;
      Object.defineProperty(Boolean, "fixed", { value: 3 }); Boolean.fixed = 9; out += Boolean.fixed;
      function strict() { "use strict"; Boolean.fixed = 1; }
      try { strict(); } catch (error) { out += error.name; }
      Array.toString = function () { return "own"; }; out += String(Array) + Array.k;
    `),
    SLOW,
  );

  it(
    "of Error is inherited by the errors' constructors",
    () =>
      agrees(`
      var out = "";
      TypeError.code = 7; out += TypeError.code + "," + Error.code + "," + RangeError.code + ",";
      Error.code = 8; out += RangeError.code + "," + TypeError.code + "," + new RangeError("q").code;
    `),
    SLOW,
  );

  it(
    "that shadows a built-in member replaces it, also beside a guard and a new one",
    () =>
      agrees(`
      var out = "";
      Object.create = function (proto) { function F() {} F.prototype = proto; return new F(); };
      out += Object.create({ q: 3 }).q;
      Date.now = function () { return 42; }; out += Date.now();
      if (!Array.isArray) Array.isArray = function () { return "never"; };
      if (!Array.isList) Array.isList = function (value) { return value instanceof Array; };
      out += Array.isArray([]) + "" + Array.isList([]) + Array.isList({});
    `),
    SLOW,
  );

  it(
    "that hides a member of Function.prototype or Object.prototype is read and called",
    () =>
      agrees(`
      var root = Object.prototype, out = "";
      Array.toString = function () { return "own" + (this === Array); };
      out += Array.toString() + Array["toString"].length + String(Array) + (Array.toString === root.toString);
      Error.toString = 3; Date.constructor = 4; out += Error.toString + "," + Date.constructor;
      Map.valueOf = function () { return "value"; }; out += Map.valueOf();
      Object.defineProperty(Set, "toString", { get: function () { return this === Set; } }); out += Set.toString;
    `),
    SLOW,
  );

  it(
    "named toString gives way to Function.prototype's or a parent constructor's where it is absent",
    () =>
      agrees(`
      var out = typeof Array.toString + ("toString" in Array);
      Array.toString = 1; out += Array.toString; delete Array.toString; out += typeof Array.toString;
      Error.toString = function () { return "parent"; }; out += TypeError.toString();
    `),
    SLOW,
  );

  it(
    "is written through a parenthesized constructor or Math",
    () =>
      agrees(`
      (Object).create = function () { return 5; }; (Math).pow = function () { return 6; };
      var out = Object.create({}) + "," + Math.pow(2, 2) + delete (Object).create + typeof Object.create;
    `),
    SLOW,
  );

  it(
    "leaves a parameter that shadows the constructor's name alone",
    () =>
      agrees(`
      function put(Array) { Array.extend = 5; return Array.extend; }
      var out = String(put({}));
    `),
    SLOW,
  );
});

describe("#8812: what the realm still cannot answer is named", () => {
  it.each([
    ["Array.fromAsync = 1;", "Array.fromAsync is not reachable"],
    ["var read = Number.parseFloat;", "Number.parseFloat is not reachable"],
    ["SharedArrayBuffer.extend = 1;", "SharedArrayBuffer.extend is not reachable"],
  ])("%s", async (source, expected) => expect(await refusal(source, runnerOptions())).toContain(expected), SLOW);

  it(
    "a key known only at run time stops the program",
    () => abortsAtRunTime(`function put(o, k) { o[k] = 1; } put(Array, "un" + "known"); var out = "";`),
    SLOW,
  );
});

describe("#8812: a read past the program's own member stops by name", () => {
  const LACKS = "member read 'constructor' of a function needs Function.prototype's properties";
  it.each([
    ["never written", "var out = typeof Array.constructor;"],
    [
      "never written, beside a held Object.prototype",
      "var root = Object.prototype; var out = typeof Array.constructor;",
    ],
    ["deleted again", "Array.constructor = 1; delete Array.constructor; var out = typeof Array.constructor;"],
    ["inherited from a constructor", "Error.constructor = 1; var out = TypeError.constructor;"],
  ])(
    "%s",
    async (_label, source) => {
      await abortsAtRunTime(source, runnerOptions(), LACKS, freshRealmOut);
    },
    SLOW,
  );
});

describe("#8812: the proof is Node's own list of keys", () => {
  const NAMES = ["Array", "Boolean", "Date", "Function", "Map", "Number", "Object", "Promise", "RegExp"];
  it.each([...NAMES, "Set", "String", "Symbol", "WeakMap", "Uint8Array"])("%s", (name) => {
    const keys: string[] = runInNewContext(`Object.getOwnPropertyNames(${name})`);
    expect(keys).toContain("prototype");
    const claimed = [...keys].filter((key) => constructorOwnMisses(`%${name}%`, key)?.includes(`%${name}%`));
    expect(claimed).toEqual([]);
    expect(constructorOwnMisses(`%${name}%`, "extend")).toBeDefined();
  });
  it("walks the chain of constructors and stops at a modelled property", () => {
    expect(constructorOwnMisses("%Int8Array%", "extend")).toEqual(["%TypedArray%"]);
    expect(constructorOwnMisses("%Int8Array%", "BYTES_PER_ELEMENT")).toEqual([]);
    expect(constructorOwnMisses("%Number%", "isNaN")).toEqual([]);
    expect(constructorOwnMisses("%TypeError%", "extend")).toEqual([]);
    expect(constructorOwnMisses("%SharedArrayBuffer%", "extend")).toBeUndefined();
  });
});
