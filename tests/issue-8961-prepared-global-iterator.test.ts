// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8961 — the global name `Iterator` (§19.3.18) on the Prepared path: read bare, off `globalThis` and by a name known
// at run time. The lib types it as an interface only, so the checker has no symbol for its value.
import { afterEach, describe, expect, it, vi } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const agrees = (_: string, program: string) => agreesWithNode(program, true, runnerOptions(), freshRealmOut);

describe("#8961: the global Iterator", () => {
  it.each([
    [
      "is %Iterator% under each way to read it",
      `var name = ["Iterator"][0], held = { Iterator };
      var I = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())).constructor;
      var out = [typeof Iterator, Iterator === I, globalThis.Iterator === I, globalThis[name] === I,
        held.Iterator === I, Iterator.name, Iterator.length, Iterator.prototype.constructor === I].join();`,
    ],
    [
      "is abstract: a call and new throw, a subclass and another new.target construct",
      `function thrown(f) { try { return String(f()); } catch (e) { return e.name; } }
      class Count extends Iterator {
        constructor(n) { super(); this.i = 0; this.n = n; }
        next() { return { done: this.i >= this.n, value: this.i++ }; }
      }
      function N() {}
      var out = [thrown(() => Iterator()), thrown(() => new Iterator()), thrown(() => Reflect.construct(Iterator, [])),
        new Count(4).map((x) => x * 2).toArray().join("-"), Reflect.construct(Iterator, [], N) instanceof N].join();`,
    ],
    [
      "its prototype, the statics and instanceof",
      `function* g() { yield 1; yield 2; }
      var out = [g() instanceof Iterator, [].values() instanceof Iterator, {} instanceof Iterator,
        Iterator.from({ next() { return { done: true }; } }).toArray().length,
        Iterator.prototype.toArray.call(g()).join("-"), Object.prototype.toString.call(Iterator.prototype)].join();`,
    ],
    [
      "its own keys and its prototype's are listed, and its helpers copied as Node's primordials do",
      `var uncurryThis = Function.prototype.bind.bind(Function.prototype.call), primordials = {};
      for (const key of Reflect.ownKeys(Iterator.prototype)) {
        const desc = Reflect.getOwnPropertyDescriptor(Iterator.prototype, key);
        if (typeof key === "string" && !("get" in desc))
          primordials["IteratorPrototype" + key[0].toUpperCase() + key.slice(1)] = uncurryThis(desc.value);
      }
      var helper = Reflect.getPrototypeOf(primordials.IteratorPrototypeDrop({ __proto__: null }, null));
      var out = [Reflect.ownKeys(Iterator).includes("from"), primordials.IteratorPrototypeToArray([3, 4].values()),
        typeof helper.next].join();`,
    ],
    [
      "a binding of the program's own hides it",
      `function local(Iterator) { return Iterator; }
      function hoisted() { { function Iterator() { return 5; } } return Iterator(); }
      var out = [local(3), hoisted(), typeof Iterator].join();`,
    ],
    [
      "a script's own function replaces it",
      `function Iterator() { return "mine"; }
      var out = Iterator() + typeof Iterator;`,
    ],
  ])("%s", agrees, 180_000);

  it.each(["Iterator<number>", "Map<string, number>"])(
    "a type position naming %s holds no realm family",
    async (type) => {
      const size = async (member: string) => {
        const source = `class A { ${member} v = 3 } export function run(): number { return new A().v; }`;
        const result = await compile(source, {
          target: "standalone",
          wholeProgram: { kind: "prepared-program-required", version: 1 },
        });
        expect(result.errors.filter((e) => e.severity === "error")).toEqual([]);
        return result.binary.length;
      };
      expect(await size(`m?: ${type};`)).toBeLessThan((await size("m?: object;")) + 1_000);
    },
  );
});
