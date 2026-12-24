// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9122 — a program that holds several kinds of iterator writes GetIterator, IteratorStep and IteratorClose once.
import { afterEach, describe, expect, it, vi } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const agrees = (_: string, program: string) => agreesWithNode(program, true, runnerOptions(), freshRealmOut);

const SOURCES = `var log = [];
  function* g() { try { yield 1; yield 2; yield 3; } finally { log.push("finally"); } }
  function list(it) { var all = []; for (const x of it) all.push(String(x)); return all.join("-"); }
  function parts(it) { const [a, b = 9, ...c] = it; return a + "|" + b + "|" + c; }
  function own(next, close) { return { [Symbol.iterator]() { return { next, get return() { log.push("return"); return close; } }; } }; }
  function error(f) { try { f(); return "none"; } catch (e) { return e instanceof Error ? e.name : String(e); } }
  var set = new Set([1, 2]), map = new Map([[1, 2]]);`;

describe("#9122: the shared steps of an iteration", () => {
  it.each([
    [
      "a loop and a pattern read every kind of iterable",
      `${SOURCES}
      var out = [[1, 2], set, map, map.keys(), g(), new Uint8Array([4, 5]), [7, 8].values(), "xaya".matchAll(/a/g)].map(list).join() +
        [[1, undefined, 3, 4], set, g()].map(parts).join() + log.join();`,
    ],
    [
      "next is read once, and return only where the loop is left",
      `${SOURCES}
      var reads = 0;
      var counted = { [Symbol.iterator]() { return { get next() { reads++; let i = 0; return () => ({ done: i > 2, value: i++ }); }, return() { log.push("return"); return {}; } }; } };
      var out = [list(counted), reads, log.length];
      { const [q] = counted; out.push(q, reads, log.length); }
      for (const x of counted) break;
      out.push(reads, log.length, list(set));
      out = out.join();`,
    ],
    [
      "each abrupt completion throws its own error",
      `${SOURCES}
      var one = () => ({ done: false, value: 1 });
      var leave = (it) => { for (const x of it) break; };
      var fail = (it) => { for (const x of it) throw new RangeError(); };
      var out = [() => list(undefined), () => list(null), () => list({}), () => list(5), () => list({ [Symbol.iterator]: () => 1 }), () => list(own(() => 1)),
        () => list(own(() => { throw "next"; })), () => leave(own(one, () => 1)), () => leave(own(one, () => { throw "return"; })), () => leave(own(one, 1)),
        () => leave(own(one)), () => fail(own(one, () => { throw "return"; })), () => fail(g()), () => list(set)].map(error).join() + log.join();`,
    ],
    [
      "a replaced next of the default array iterator is called",
      `${SOURCES}
      var proto = Object.getPrototypeOf([][Symbol.iterator]()), next = proto.next, calls = 0;
      proto.next = function () { calls++; return next.call(this); };
      var out = [list([1, 2]), list(set), calls];
      proto.next = next;
      out = out.concat(list([1, 2]), calls).join();`,
    ],
  ])("%s", agrees, 180_000);

  it("a loop more costs little", async () => {
    const size = async (loops: number) => {
      const more = Array.from(
        { length: loops },
        (_, i) => `function f${i}(x) { let n = 0; for (const y of x) n++; return n; }`,
      );
      const source = `function* g() { yield 1; } const map = new Map([[1, 2]]), set = new Set([1]);
        ${more.join("\n")}
        export function run() { return ${more.map((_, i) => `f${i}(g()) + f${i}(map) + f${i}(set)`).join(" + ")}; }`;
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
    expect((await size(6)) - (await size(1))).toBeLessThan(5 * 2_500);
  }, 180_000);
});
