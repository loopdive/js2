// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8983 — built-ins a program finds at run time only: Node's `primordials.js` reads the global constructors by name and
// the prototypes' methods from their key lists, then calls and constructs through what it found.
import { afterEach, describe, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const agrees = (_: string, program: string) => agreesWithNode(program, true, runnerOptions(), freshRealmOut);

describe("#8983: built-ins found at run time", () => {
  it.each([
    [
      "a constructor read off the global object by name constructs and is called",
      `var p = {};
      ["Array", "Date", "Error", "Map", "Set", "WeakMap", "Promise", "RegExp", "WeakRef"].forEach((n) => { p[n] = globalThis[n]; });
      var key = {}, out = [new p.Map([[1, 2]]).get(1), new p.Set([1, 1]).size, new p.WeakMap([[key, 3]]).get(key),
        new p.Array(4).length, p.Array(1, 2).length, new p.Date(5).getTime(), p.Error("m").message,
        new p.RegExp("a+").exec("baa")[0], new p.WeakRef(key).deref() === key, typeof new p.Promise(() => {}).then].join();`,
    ],
    [
      "a class extends a local that holds a constructor read by name",
      `var p = {};
      ["Map", "Promise", "WeakRef"].forEach((n) => { p[n] = globalThis[n]; });
      var out = (function ({ Map, Promise, WeakRef }) {
        class SafeMap extends Map {}
        class SafePromise extends Promise {}
        class SafeWeakRef extends WeakRef { constructor(target) { super(target); } }
        var key = {}, map = new SafeMap([[1, 2]]);
        return [map.get(1), map instanceof SafeMap, typeof new SafePromise(() => {}).then, new SafeWeakRef(key).deref() === key].join();
      })(p);`,
    ],
    [
      "the next method of a String iterator as a value",
      `var next = Object.getPrototypeOf(""[Symbol.iterator]()).next;
      var it = "ab"[Symbol.iterator]();
      var out = [next.call(it).value, next.call(it).value, next.call(it).done].join();`,
    ],
    [
      "Node's makeSafe calls each method of Map and Set that takes no argument",
      `var uncurryThis = Function.prototype.bind.bind(Function.prototype.call);
      function makeSafe(unsafe, safe) {
        var next = uncurryThis(Object.getPrototypeOf(new unsafe()[Symbol.iterator]()).next), dummy = new unsafe();
        Reflect.ownKeys(unsafe.prototype).forEach((key) => {
          if (Reflect.getOwnPropertyDescriptor(safe.prototype, key)) return;
          var desc = Reflect.getOwnPropertyDescriptor(unsafe.prototype, key);
          if (typeof desc.value === "function" && desc.value.length === 0 && Symbol.iterator in (desc.value.call(dummy) || {})) {
            var create = uncurryThis(desc.value);
            desc.value = function () { return next(create(this)); };
          }
          Reflect.defineProperty(safe.prototype, key, { __proto__: null, ...desc });
        });
        Object.setPrototypeOf(safe.prototype, null);
        return safe;
      }
      var SafeMap = makeSafe(Map, class SafeMap extends Map { constructor(i) { super(i); } });
      var SafeSet = makeSafe(Set, class SafeSet extends Set { constructor(i) { super(i); } });
      var map = new SafeMap([["k", "v"]]);
      var out = [map.keys().value, map.values().value, map.entries().value, new SafeSet([7]).values().value].join();`,
    ],
    [
      "the own keys of the prototypes of async functions and async generators",
      `var af = Object.getPrototypeOf(async function () {}), ag = Object.getPrototypeOf(async function* () {});
      var out = [af, ag, ag.prototype].map((o) => Reflect.ownKeys(o).map(String).join("|")).join();`,
    ],
  ])("%s", agrees, 180_000);
});
