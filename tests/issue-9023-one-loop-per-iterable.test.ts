// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9023 — a built-in finds the iterator of its iterable first, then runs one loop over it.
import { afterEach, describe, expect, it, vi } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const agrees = (_: string, program: string) => agreesWithNode(program, true, runnerOptions(), freshRealmOut);

describe("#9023: built-ins over iterators", () => {
  it.each([
    [
      "each built-in reads each iterator to its end",
      `function* g() { yield [1, 2]; yield [3, 4]; }
      var map = new Map(g()), set = new Set([5, 6, 5]);
      var out = [Array.from(g()).length, Array.from(map).join("|"), Array.from(map.keys()).join("|"), new Set(map.values()).size,
        [...set, ...map.entries()].length, new Map(map).get(3), Object.fromEntries(g())[1], Math.max(...set)].join();`,
    ],
    [
      "a consumer that throws closes the iterator, whose own error gives way",
      `var log = [];
      function source(name, onReturn) {
        return { [Symbol.iterator]() { return { next() { return { done: false, value: 1 }; }, get return() { log.push(name); return onReturn; } }; } };
      }
      function* g() { try { yield 1; } finally { log.push("finally"); } }
      var attempt = (f) => { try { f(); } catch (e) { log.push(e.name); } };
      attempt(() => new Map(source("called", () => 1)));
      attempt(() => new Map(source("throws", () => { throw new RangeError(); })));
      attempt(() => new WeakSet(source("none", undefined)));
      attempt(() => Array.from(source("mapper", () => ({})), () => { throw new SyntaxError(); }));
      attempt(() => new Map(g()));
      var out = log.join();`,
    ],
    [
      "a step that answers no object, or has no method, throws and closes nothing",
      `var log = [];
      var over = (iterator) => ({ [Symbol.iterator]: () => iterator });
      var attempt = (f) => { try { f(); } catch (e) { log.push(e.name); } };
      var closing = { return() { log.push("closed"); return {}; } };
      function* g() { yield 1; }
      attempt(() => [...g(), ...over({ next: () => 1, ...closing })]);
      attempt(() => new Set(over(closing)));
      attempt(() => Array.from(over({ next() { throw new RangeError(); }, ...closing })));
      var out = log.join();`,
    ],
    [
      "a replaced next of a built-in iterator is called",
      `var proto = Object.getPrototypeOf(new Map().entries()), next = proto.next, calls = 0;
      proto.next = function () { calls++; return next.call(this); };
      var out = [Array.from(new Map([[1, 2]])).length, [...new Map([[1, 2], [3, 4]]).keys()].length, calls].join();
      proto.next = next;`,
    ],
    [
      "flatMap opens what its callback answers, and Array.from reads what has no iterator",
      `function* g() { yield 1; yield 2; }
      var from = (x) => Array.from(x).length;
      var out = [g().flatMap((x) => (x === 1 ? [x, x] : g())).toArray().join("|"), from({ length: 3 }), from(5), from(function (a) {}),
        Uint8Array.from({ length: 2, 0: 7 }).join("|"), new Uint8Array(new Set([1, 2])).join("|")].join();`,
    ],
  ])("%s", agrees, 180_000);

  it("a built-in holds one loop per family of iterator", async () => {
    const size = async (more: string) => {
      const source = `function* g() { yield 1; } var map = new Map([[1, 2]]);
        function f(x) { return Array.from(x).length${more}; }
        export function run() { return f(map.keys()) + f(g()) + String([{}]).length; }`;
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
    expect(await size(" + [...x].length")).toBeLessThan((await size("")) + 20_000);
  });
});
