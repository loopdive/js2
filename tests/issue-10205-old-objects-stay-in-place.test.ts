// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10205) Linear memory collects what is new without reading everything a program keeps.
import { describe, expect, it } from "vitest";
import { compiledForLinearMemory } from "./helpers/linear-memory.js";
import type { Exports } from "./helpers/neutral-programs.js";

const MEGABYTE = 2 ** 20;

/** The functions `names` of the program on linear memory and in JavaScript. */
async function both(source: string, names: readonly string[]) {
  const list = `{ ${names.join(", ")} }`;
  const actual = await compiledForLinearMemory(`${source}\nexport ${list};`, names);
  return { actual, expected: new Function(`${source} return ${list};`)() as Exports };
}

/** Each way to put a new object into one that is old, or to move it there. `at` is a random number. */
const WRITES = [
  "state.cells[at % 300] = box(at);",
  // The same element again: with an old object in between, it is in the list twice.
  "state.cells[at % 300] = state.old; state.cells[at % 300] = box(at);",
  "state.cells.copyWithin(at % 150, 150, 150 + (at % 100));",
  "state.cells.push(box(at)); state.cells.shift();",
  "state.cells.splice(at % 200, 2, box(at), box(at + 1));",
  "state.cells.reverse();",
  "state.cells.fill(box(at), at % 300, (at % 300) + 5);",
  "state.cells.sort((a, b) => a.n - b.n);",
  "state.cells = state.cells.slice().concat();",
  "state.texts[at % 50] = state.texts[(at * 7) % 50].slice(0, 20) + at;",
  "state.numbers[at % 90] = at % 3 ? at / 2 : { half: at };",
  'state.byName.set("k" + (at % 60), box(at));',
  'state.byName.delete("k" + (at % 60));',
  "state.known.add(state.cells[at % 300]); if (state.known.size > 40) state.known.clear();",
  'state.table["p" + (at % 40)] = box(at);',
  "state.old.next = box(at);",
  "state.chain = { n: at, next: at % 50 ? state.chain : null };",
  "state.closures[at % 20] = counter(at);",
  "state.weak.set(state.cells[at % 300], box(at));",
];
const PROGRAM = `
  function box(n) { return { n: n, text: "b" + n, next: null }; }
  function counter(n) { let held = box(n); return () => { held = box(held.n + 1); return held.n; }; }
  const state = {
    cells: Array.from({ length: 300 }, (_, i) => box(i)), texts: Array.from({ length: 50 }, (_, i) => "t" + i),
    numbers: Array.from({ length: 90 }, (_, i) => i), byName: new Map(), known: new Set(), table: {}, old: box(0),
    chain: null, closures: Array.from({ length: 20 }, (_, i) => counter(i)), weak: new WeakMap(),
  };
  let random = 1;
  function step() {
    random = (random * 48271) % 2147483647;
    const at = random >> 4;
    switch (random % ${WRITES.length}) {
      ${WRITES.map((write, index) => `case ${index}: { ${write} break; }`).join("\n")}
    }
    const waste = [box(at), at, "w" + at];
    return waste[0].n % 1000;
  }
  function steps(n) { let sum = 0; for (let i = 0; i < n; i++) sum = (sum + step()) % 1000003; return sum; }
  function digest(seed) {
    let sum = seed;
    const add = (n) => { sum = (sum * 31 + n) % 1000003; };
    const read = (each) => { add(each.n % 1000); add(each.text.length); add(each.text.charCodeAt(1)); };
    state.cells.forEach(read);
    for (const cell of state.cells) if (state.weak.has(cell)) read(state.weak.get(cell));
    for (const text of state.texts) add(text.length + text.charCodeAt(text.length - 1));
    for (const each of state.numbers) add(typeof each === "number" ? Math.floor(each) % 1000 : each.half % 1000);
    for (const [key, value] of state.byName) { add(key.length); read(value); }
    for (const each of state.known) read(each);
    for (const key of Object.keys(state.table)) read(state.table[key]);
    if (state.old.next) read(state.old.next);
    for (let link = state.chain; link; link = link.next) add(link.n % 1000);
    for (const next of state.closures) add(next() % 1000);
    return sum;
  }`;

describe("#10205 an old object that gets a reference to a new one", () => {
  it("keeps it, however it got there", { timeout: 60_000 }, async () => {
    const { actual, expected } = await both(PROGRAM, ["step", "steps", "digest"]);
    for (let round = 0; round < 40; round++) {
      // Collected in a loop of one call, and between short calls.
      expect(actual.steps!(4000)).toBe(expected.steps!(4000));
      for (let i = 0; i < 400; i++) expect(actual.step!(0)).toBe(expected.step!(0));
      expect([round, actual.digest!(round)]).toEqual([round, expected.digest!(round)]);
    }
  });

  it("keeps it when more are written than the list has room for", { timeout: 60_000 }, async () => {
    const source = `
      const all = Array.from({ length: 60_000 }, (_, i) => ({ n: i, held: null }));
      function write(k) { for (let i = 0; i < all.length; i++) all[i].held = { n: i + k }; return k; }
      function sum(k) { let sum = 0; for (const each of all) sum = (sum * 3 + each.held.n + k) % 1000003; return sum; }`;
    const { actual, expected } = await both(source, ["write", "sum"]);
    for (let k = 0; k < 30; k++)
      for (const name of ["write", "sum"]) expect([k, actual[name]!(k)]).toEqual([k, expected[name]!(k)]);
    // The program keeps about 8 MB, and allocates 60.
    expect(actual.memory.buffer.byteLength).toBeLessThan(32 * MEGABYTE);
  });
});

describe("#10205 what a program keeps", () => {
  const STORE = `
    const store = [];
    let newest = null;
    function fill(n) { for (let i = 0; i < n; i++) store.push({ n: i, text: "r" + i, at: { x: i } }); return store.length; }
    function handle(i) {
      const waste = [];
      for (let k = 0; k < 20; k++) waste.push({ k: k, text: "w" + (i + k) });
      newest = { i: i, waste: waste };
      return waste.length;
    }
    function check(n) { let bad = 0; for (let i = 0; i < n; i++) if (store[i].n !== i || store[i].at.x !== i) bad++; return bad; }`;
  /** The longest of the calls that collect, and how many of them take long, without the outliers of a busy machine. */
  it("is not read again for each piece of garbage", { timeout: 120_000 }, async () => {
    const { actual } = await both(STORE, ["fill", "handle", "check"]);
    actual.fill!(400_000);
    const times: number[] = [];
    for (let i = 0; i < 60_000; i++) {
      const start = performance.now();
      actual.handle!(i);
      times.push(performance.now() - start);
    }
    expect(actual.check!(400_000)).toBe(0);
    times.sort((a, b) => b - a);
    // Several collections run. Only the first may be a full one, because next to nothing of the garbage gets old.
    const total = times.slice(0, 20).reduce((sum, time) => sum + time, 0);
    expect(times[0]! / (total / 20)).toBeGreaterThan(3);
  });
});
