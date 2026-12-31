// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10157) Linear memory frees what a function with a loop has built and no longer keeps when the function ends.
import { describe, expect, it } from "vitest";
import { compiledForLinearMemory } from "./helpers/linear-memory.js";
import type { Exports } from "./helpers/neutral-programs.js";

const MEGABYTE = 2 ** 20;

/** So many elements take more memory than a function may leave behind without looking at it. */
const LARGE = 250_000;

/** The functions `names` of the program on linear memory and in JavaScript. */
async function both(source: string, names: readonly string[]) {
  const list = `{ ${names.join(", ")} }`;
  const actual = await compiledForLinearMemory(`${source}\nexport ${list};`, names);
  return { actual, expected: new Function(`${source} return ${list};`)() as Exports };
}
/** The bytes of memory after `run(LARGE)`, which gives the answer that JavaScript gives. */
async function bytesOf(source: string): Promise<number> {
  const { actual, expected } = await both(source, ["run"]);
  for (const n of [10, LARGE]) expect([n, actual.run!(n)]).toEqual([n, expected.run!(n)]);
  return actual.memory.buffer.byteLength;
}

/** `calls` in a row, without a loop around them: only the end of each can free what it has built. */
const inARow = (calls: number, call: (index: number) => string): string =>
  Array.from({ length: calls }, (_, index) => `total = (total * 3 + ${call(index)}) % 1000003;`).join("\n");

const BUILD = `
  function build(n, k) {
    const all = [];
    for (let i = 0; i < n; i++) all.push({ a: i + k, b: "x" + i });
    return all;
  }`;

describe("#10157 a function whose loop builds something", () => {
  const phases = `${BUILD}
      function phase(n, k) {
        const all = build(n, k);
        let sum = 0;
        for (const each of all) sum = (sum + each.a + each.b.length) % 1000003;
        return sum;
      }`;

  it("leaves nothing behind when nobody keeps it", { timeout: 60_000 }, async () => {
    const source = `${phases}
      function run(n) { let total = 0; ${inARow(12, (index) => `phase(n, ${index})`)} return total; }`;
    // All of them would take about 800 MB.
    expect(await bytesOf(source)).toBeLessThan(200 * MEGABYTE);
  });

  it("releases smaller batches after one large batch (#10677)", { timeout: 60_000 }, async () => {
    const source = `${phases}
      function run(n) {
        let total = phase(n, 1);
        ${inARow(12, (index) => `phase(${LARGE}, ${index})`)}
        return total;
      }`;
    const { actual, expected } = await both(source, ["run"]);
    expect(actual.run!(1_100_000)).toBe(expected.run!(1_100_000));
    expect(actual.memory.buffer.byteLength).toBeLessThan(450 * MEGABYTE);
  });

  it("leaves nothing behind when a helper's helper filled its array", { timeout: 60_000 }, async () => {
    const source = `
      function fill(all, n, k) { for (let i = 0; i < n; i++) all.push({ a: i + k, b: "x" + i }); return n; }
      function fillAll(all, n, k) { return fill(all, n, k) + 1; }
      function phase(n, k) { const all = []; return fillAll(all, n, k) + all[n - 1].a; }
      function run(n) { let total = 0; ${inARow(12, (index) => `phase(n, ${index})`)} return total; }`;
    expect(await bytesOf(source)).toBeLessThan(200 * MEGABYTE);
  });

  /** Where a function leaves the last tenth of what it has built, and how the program reads that after other calls. */
  const PLACES: readonly (readonly [place: string, leave: string, read: string])[] = [
    ["its result", "return part;", "sum(kept)"],
    ["a function it returns", "return () => part;", "sum(kept())"],
    ["a text it returns", 'return part.map((each) => each.b).join("");', "kept.length + kept.charCodeAt(9)"],
    ["a global", "held = part; return 0;", "sum(held)"],
    ["an older object", "older.cells[k] = part; return k;", "sum(older.cells[kept])"],
    ["a map", 'older.byName.set("k" + k, part); return "k" + k;', "sum(older.byName.get(kept))"],
    ["an array of its caller", "into.push(part); return 0;", "sum(into[into.length - 1])"],
    ["an exception", "throw part;", "sum(kept)"],
  ];
  it("keeps what something still refers to", { timeout: 60_000 }, async () => {
    const functions = PLACES.map(
      ([, leave, read], place) => `
      function make${place}(n, k, into) {
        const all = [], part = [];
        for (let i = 0; i < n; i++) all.push({ a: i + k, b: "x" + i });
        for (let i = 0; i < n; i += 10) part.push(all[i]);
        ${leave}
      }
      function use${place}(n, k) {
        const into = [];
        let kept;
        try { kept = make${place}(n, k, into); } catch (error) { kept = error; }
        const waste = build(n, k + 1);
        return ${read} + waste.length;
      }
      function run${place}(n) { return use${place}(n, 0) * 3 + use${place}(n, 1); }`,
    );
    const names = PLACES.map((_, place) => `run${place}`);
    const { actual, expected } = await both(
      `${BUILD}
      const older = { cells: [null, null], byName: new Map() };
      let held = null;
      function sum(all) { let total = 0; for (const each of all) total = (total * 3 + each.a + each.b.length) % 1000003; return total; }
      ${functions.join("")}`,
      names,
    );
    for (const [place, name] of names.entries())
      expect([PLACES[place]![0], actual[name]!(LARGE)]).toEqual([PLACES[place]![0], expected[name]!(LARGE)]);
  });

  it(
    "may be left from the middle of its loop, by a return, a branch or an exception",
    { timeout: 60_000 },
    async () => {
      const source = `${BUILD}
      function find(n, k) {
        const seen = [];
        outer: for (let i = 0; i < n; i++) {
          seen.push({ i: i, text: "t" + i });
          for (let j = 0; j < 3; j++) {
            const probe = { i: i, j: j };
            if (k % 3 === 0 && probe.i === n - 2) return { found: seen[i - 1], count: seen.length };
            if (k % 3 === 1 && probe.i === n - 2) break outer;
            if (k % 3 === 2 && probe.i === n - 2) throw { found: seen[i - 1], count: seen.length };
          }
        }
        return { found: seen[seen.length - 1], count: seen.length };
      }
      function use(n, k) {
        let result;
        try { result = find(n, k); } catch (error) { result = error; }
        const waste = build(n, k);
        return result.found.i + result.found.text.length + result.count + waste.length;
      }
      function run(n) { let total = 0; ${inARow(12, (index) => `use(n, ${index})`)} return total; }`;
      // All calls together would take more than a gigabyte.
      expect(await bytesOf(source)).toBeLessThan(400 * MEGABYTE);
    },
  );

  // Collecting at each end would copy everything 300 times, which takes more than a minute.
  it("does not collect again and again what is still in use", { timeout: 30_000 }, async () => {
    const { actual, expected } = await both(
      `const out = [], visits = [];
      function visit(depth) {
        for (let i = 0; i < 2; i++) out.push({ depth: depth, i: i });
        if (depth === 0) {
          for (let i = 0; i < 2000000; i++) out.push({ depth: i, i: i });
          return 0;
        }
        return visits[depth % 2](depth - 1) + 1;
      }
      visits.push(visit, visit);
      function run(depth) { return visit(depth) + out.length; }`,
      ["run"],
    );
    expect(actual.run!(300)).toBe(expected.run!(300));
  });
});
