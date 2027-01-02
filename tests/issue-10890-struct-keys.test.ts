// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10890: an object with a struct is found as the key of a collection as fast as any other object. */
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { IDENTIFIED_HEADER } from "../src/ir/core/sealed-header.js";
import { instantiate } from "./helpers/neutral-programs.js";
import { compiled, engineAnswerOf, run } from "./helpers/sealed-programs.js";

const CLASSES = `
function Made(x) { this.x = x; }
class Point { constructor(x) { this.x = x; } twice() { return this.x * 2; } }
class Derived extends Point { constructor(x) { super(x); this.y = x + 1; } }`;
/** How each kind of key is made from the number `i`. */
const MADE = {
  made: "new Made(i)",
  point: "new Point(i)",
  derived: "new Derived(i)",
  literal: '({ x: i, text: "t" })',
  numbers: "[i, i + 1]",
  typed: "new Float64Array(2)",
  closure: "() => i",
};
const KINDS = Object.entries(MADE);

/** A function for each kind, so that each knows what its keys are. To go through a collection would make them general. */
const ANSWERS = `${CLASSES}
${KINDS.map(
  ([kind, made]) => `
function ${kind}() {
  const keys = [];
  for (let i = 0; i < 50; i++) keys.push(${made});
  const map = new Map(), set = new Set(), weakMap = new WeakMap(), weakSet = new WeakSet();
  for (let i = 0; i < 50; i++) {
    const key = keys[i];
    map.set(key, i); set.add(key); weakMap.set(key, i); weakSet.add(key);
  }
  let found = 0;
  for (let i = 0; i < 50; i++) {
    const key = keys[i], other = ${made};
    if (map.get(key) === i && weakMap.get(key) === i && set.has(key) && weakSet.has(key)) found++;
    if (map.has(other) || set.has(other) || weakMap.has(other)) found += 1000;
  }
  for (let i = 0; i < 50; i += 2) { map.delete(keys[i]); set.delete(keys[i]); weakMap.delete(keys[i]); }
  let left = 0;
  for (let i = 0; i < 50; i++) left += map.has(keys[i]) && set.has(keys[i]) && weakMap.has(keys[i]) ? i : 0;
  return [found, left, map.size, set.size].join();
}`,
).join("")}
function test() {
  const first = new Point(5), second = new Point(5);
  const named = new Map([[first, "a"], [second, "b"], [null, "c"], [undefined, "d"], [5, "e"]]);
  first.x = 9;
  return [
    ${KINDS.map(([kind]) => `${kind}()`)},
    named.get(first), named.get(second), named.get(null), named.get(undefined), named.get(5), named.get(new Point(5)),
    first.x, first.twice(), new Made(3).x, new Derived(3).y,
  ].join(" ");
}`;

it.each([
  { target: "standalone" },
  // (#11110) No pass over the finished module corrects there what the hash function gets wrong.
  { target: "standalone", prefer: "quick-build" },
  { target: "linear" },
])("keys of every kind answer as in the JS engine with %o", async (options) => {
  const { answer, sealed } = await run(ANSWERS, "real", options);
  expect(answer).toBe(engineAnswerOf(ANSWERS));
  expect(sealed).toEqual(["Derived", "Made", "Point"]);
});

const LOOKUPS = `${CLASSES}
${KINDS.map(
  ([kind, made]) => `
/** Finds each of \`n\` keys. */
export function ${kind}(n) {
  const keys = [];
  for (let i = 0; i < n; i++) keys.push(${made});
  const map = new Map();
  for (let i = 0; i < n; i++) map.set(keys[i], i);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += map.get(keys[i]);
  return sum;
}`,
).join("")}`;

describe.each(["standalone", "linear"] as const)("on %s", (target) => {
  it("a lookup does not walk past the other keys", { timeout: 120_000 }, async () => {
    const names = Object.keys(MADE);
    const program = typedEntryProgram(
      LOOKUPS,
      names.map((name) => ({ name, arity: 1 })),
    );
    const built = await compilePreparedBenchmark(program, { target });
    if (!built.ok) throw new Error(built.error);
    const exports = instantiate(built.binary);
    const n = 20_000;
    const timed = (name: string): number => {
      const start = performance.now();
      expect(exports[name]!(n)).toBe((n * (n - 1)) / 2);
      return performance.now() - start;
    };
    timed("closure");
    const usual = Math.max(timed("closure"), 5);
    // Walking past half of the keys each time takes some hundred times as long.
    const slow = names.map((name) => ({ name, factor: timed(name) / usual })).filter(({ factor }) => factor > 20);
    expect(slow).toEqual([]);
  });
});

it("only a program with such keys has room for their numbers", async () => {
  const hasRoomWith = async (key: string) => {
    const source = `class Point { constructor(x) { this.x = x; } }
function test() { const p = new Point(1), map = new Map(); map.set(${key}, p); return String(map.get(${key}).x); }`;
    const { wat } = await compiled(source, "real", { emitWat: true });
    return wat.includes(`(type $${IDENTIFIED_HEADER.className} `);
  };
  expect(await hasRoomWith("p")).toBe(true);
  expect(await hasRoomWith('"p"')).toBe(false);
});
