// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #7723: Array.prototype.pop on the Prepared standalone path, for arrays and borrowed array-like receivers.
import { afterEach, expect, it, vi } from "vitest";
import { compile, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

it("uses the same function for native arrays and borrowed receivers without Wasm imports", async () => {
  const source = `
    var array = [1, 2];
    var pop = Array.prototype.pop;
    var receiver = { 0: 4, length: 1 };
    var out = String(array.pop === pop) + ":" + String(array.pop()) + ":" + String(array.length)
      + ":" + String(pop.call(receiver)) + ":" + String(receiver.length) + ":" + String(receiver.hasOwnProperty("0"));
  `;
  await agrees(source);
  const result = await compile(source, runnerOptions(), undefined, "refuse");
  expect(requiredPreparedEmission(result)).toBeDefined();
  expect(Buffer.from(result.binary).includes("js.object.try-array-pop")).toBe(true);
  expect(WebAssembly.Module.imports(new WebAssembly.Module(result.binary))).toEqual([]);
});

it("coerces length once, reads the last inherited value, and only then writes length", () =>
  agrees(`
    var log = "";
    var proto = { get 0() { log += "I"; return 7; } };
    var receiver = Object.create(proto);
    Object.defineProperty(receiver, "length", {
      get: function () { log += "L"; return { valueOf: function () { log += "C"; return 1.8; } }; },
      set: function (length) { log += "S" + String(length) + String(this.hasOwnProperty("0")); }
    });
    var out = String(Array.prototype.pop.call(receiver)) + ":" + log;
  `));

it("stops a failed delete before writing length and keeps a successful delete when the length write fails", () =>
  agrees(`
    var log = "";
    var first = { get length() { log += "L"; return 1; }, set length(n) { log += "S"; } };
    Object.defineProperty(first, "0", { get: function () { log += "G"; return 7; } });
    try { Array.prototype.pop.call(first); } catch (e) { log += String(e instanceof TypeError); }
    var second = { get 0() { log += "R"; return 8; } };
    Object.defineProperty(second, "length", { value: 1 });
    try { Array.prototype.pop.call(second); } catch (e) { log += String(e instanceof TypeError); }
    var out = log + ":" + String(first.hasOwnProperty("0")) + ":" + String(second.hasOwnProperty("0"));
  `));

it("writes zero for an empty receiver and clamps an ordinary array-like length", () =>
  agrees(`
    var pop = Array.prototype.pop;
    var empty = { length: -1 };
    var readOnly = {};
    Object.defineProperty(readOnly, "length", { value: 0 });
    var upper = { "9007199254740990": 9, length: Infinity };
    var out = String(pop.call(empty)) + ":" + String(empty.length) + ":" + String(pop.call(upper))
      + ":" + String(upper.length);
    try { pop.call(readOnly); } catch (e) { out += ":" + String(e instanceof TypeError); }
  `));

it("rejects null and String receivers with the intrinsic TypeError", () =>
  agrees(`
    var pop = Array.prototype.pop;
    var out = "";
    try { pop.call(null); } catch (e) { out += String(e instanceof TypeError); }
    try { pop.call("x"); } catch (e) { out += String(e instanceof TypeError); }
    try { pop.call(new String("")); } catch (e) { out += String(e instanceof TypeError); }
  `));

it("boxes primitive receivers of borrowed pop and exposes the correct object to inherited setters", () =>
  agrees(`
    var pop = Array.prototype.pop;
    var out = String(pop.call(false)) + ":" + String(pop.call(42));
    var seen;
    var writes = "";
    Object.defineProperty(Object.prototype, "length", {
      get: function () { return 0; },
      set: function (length) { writes += String(length); seen = this; },
      configurable: true
    });
    pop.call(false);
    var boolean = seen;
    pop.call(42);
    var number = seen;
    delete Object.prototype.length;
    out += ":" + writes + ":" + Object.prototype.toString.call(boolean) + ":" + String(boolean.valueOf())
      + ":" + Object.prototype.toString.call(number) + ":" + String(number.valueOf());
  `));

// #7694: the Array family may come only from Object.getOwnPropertyNames; borrowed pop and push still box a Boolean or
// Number receiver (their Boolean and Number wrappers are reserved after that family is known).
it("boxes Boolean and Number receivers when the Array family comes from getOwnPropertyNames", () =>
  agrees(`
    var names = Object.getOwnPropertyNames;
    var list = names({});
    var pop = list.pop, push = list.push;
    var out = String(pop.call(true)) + ":" + String(pop.call(1)) + ":" + String(push.call(false))
      + ":" + String(push.call(2, "x"));
  `));

it("boxes primitive receivers when the Array family comes from RegExp.prototype.exec", () =>
  agrees(`
    var list = /x/.exec("x");
    var pop = list.pop, push = list.push;
    var out = String(pop.call(true)) + ":" + String(push.call(2, "x"));
  `));

it("reuses native tail storage while preserving deletion before a failing length write", () =>
  agrees(`
    var array = [1, 2, 3];
    var out = String(array.pop()) + ":" + String(array.pop());
    array.push(4);
    out += ":" + Object.keys(array).join(",") + ":" + String(array.pop()) + ":" + String(array.length);

    var readOnly = [11];
    Object.defineProperty(readOnly, "length", { writable: false });
    try { readOnly.pop(); } catch (e) { out += ":" + String(e instanceof TypeError); }
    out += ":" + String(readOnly.length) + ":" + String(readOnly.hasOwnProperty("0"));

    var fixed = [13];
    Object.defineProperty(fixed, "0", { configurable: false });
    try { fixed.pop(); } catch (e) { out += ":" + String(e instanceof TypeError); }
    out += ":" + String(fixed.length) + ":" + String(fixed[0]);

    var accessor = [0];
    Object.defineProperty(accessor, "0", {
      get: function () { out += ":" + String(this.length); return 17; }, configurable: true
    });
    out += ":" + String(accessor.pop()) + ":" + String(accessor.length);

    var hole = [];
    hole.length = 1;
    Object.defineProperty(Array.prototype, "0", {
      get: function () { out += ":" + String(this.length); return 19; }, configurable: true
    });
    var inherited = hole.pop();
    delete Array.prototype["0"];
    out += ":" + String(inherited) + ":" + String(hole.length);

    var overridden = [23];
    overridden.pop = function () { return 29; };
    out += ":" + String(overridden.pop()) + ":" + String(overridden.length);

    var nullable = [0, 0];
    nullable[0] = undefined;
    nullable[1] = null;
    out += ":" + String(nullable.pop()) + ":" + String(nullable.pop()) + ":" + String(nullable.length);
  `));
