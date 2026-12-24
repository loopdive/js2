// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8979 — the constructions of a keyed collection from a value of unknown kind share one function that adds the
// iterable's entries.
import { afterEach, describe, expect, it, vi } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const agrees = (_: string, program: string) => agreesWithNode(program, true, runnerOptions(), freshRealmOut);

describe("#8979: a collection filled by a shared function", () => {
  it.each([
    [
      "each collection from each iterable, through a value",
      `function make(C, x) { return new C(x); }
      function* pairs() { yield [1, 2]; yield [3, 4]; }
      var key = {}, set = make(Set, [1, 2, 2]);
      var out = [set.size, make(Set, set).size, new Set("ab").size, make(Set, "abca").size, make(Map, pairs()).get(3), make(Map, null).size,
        make(Map, make(Map, [[5, 6]])).get(5), make(WeakMap, [[key, 7]]).get(key), make(WeakSet, [key]).has(key)].join();`,
    ],
    [
      "a replaced adder is read once and called, and one that is no function throws",
      `function make(C, x) { return new C(x); }
      var add = Set.prototype.add, calls = 0, thrown;
      Set.prototype.add = function (v) { calls++; return add.call(this, v * 2); };
      var doubled = make(Set, [1, 2]).has(4);
      Set.prototype.add = 3;
      try { make(Set, [1]); } catch (e) { thrown = e.name; }
      Set.prototype.add = add;
      var out = [doubled, calls, thrown, make(Set, undefined).size].join();`,
    ],
    [
      "an entry that is no object closes the iterator; a value that is no iterable throws",
      `var closed = 0, names = [];
      var one = { [Symbol.iterator]() { return { next() { return { done: false, value: 1 }; }, return() { closed++; return {}; } }; } };
      for (var x of [one, 1, {}]) try { new Map(x); } catch (e) { names.push(e.name); }
      class Heir extends Map { constructor(x) { super(x); } }
      var out = [names, closed, new Heir([[1, 2]]).get(1)].join();`,
    ],
  ])("%s", agrees, 180_000);

  it("a further construction adds a call, not another loop", async () => {
    const size = async (more: string) => {
      const source = `function f(x) { return new Set(x).size${more}; } export function run() { return f([1]) + f("ab"); }`;
      const { errors, binary } = await compile(source, {
        fileName: "entry.js",
        allowJs: true,
        target: "standalone",
        skipSemanticDiagnostics: true,
        wholeProgram: { kind: "prepared-program-required", version: 1 },
      });
      expect(errors.filter(({ severity }) => severity === "error")).toEqual([]);
      return binary.length;
    };
    expect(await size(" + new Set(x).size + new Set(x).size")).toBeLessThan((await size("")) + 1_000);
  });
});
