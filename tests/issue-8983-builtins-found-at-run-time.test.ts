// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8983 — built-ins a program finds at run time only: Node's `primordials.js` reads the global constructors by name,
// then calls, constructs and extends what it found.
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
      "a wrapper constructor whose name the source does not spell is called",
      `var read = (a, b) => globalThis[a + b];
      var out = [read("Num", "ber")("12") + 1, read("Str", "ing")(12) + 1, read("Boo", "lean")("")].join();`,
    ],
    [
      "the next method of a String iterator as a value",
      `var next = Object.getPrototypeOf(""[Symbol.iterator]()).next;
      var it = "ab"[Symbol.iterator]();
      var out = [next.call(it).value, next.call(it).value, next.call(it).done].join();`,
    ],
    [
      "the own keys of the prototypes of async functions and async generators",
      `var af = Object.getPrototypeOf(async function () {}), ag = Object.getPrototypeOf(async function* () {});
      var out = [af, ag, ag.prototype].map((o) => Reflect.ownKeys(o).map(String).join("|")).join();`,
    ],
  ])("%s", agrees, 180_000);
});
