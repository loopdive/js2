// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9466) Linear memory frees what the passes of a long loop no longer keep, while functions are active.
import { describe, expect, it } from "vitest";
import { linearProgramOnPage } from "./helpers/linear-page-program.js";
import { compiledForLinearMemory } from "./helpers/linear-memory.js";
import type { Exports } from "./helpers/neutral-programs.js";

const MEGABYTE = 2 ** 20;

/**
 * `run(n)` takes `n` steps in one call. What the steps leave behind lies in every kind of place that a collection has to
 * know: variables of the loop, of a loop around it and of functions that called this one, globals and older objects.
 */
const SOURCE = `
  function digits(n) { return "" + n; }
  class Shape { constructor(n) { this.n = n; this.name = "s" + digits(n); } size() { return this.n + this.name.length; } }
  const state = { text: "", cells: [], byName: new Map(), shape: new Shape(1), table: {} };
  let wasted = null, global = { n: 0, next: null };
  function counter(n) { let held = { n: n }; return function () { held = { n: held.n + 1 }; return held.n; }; }
  function* generate(n) { const held = [n]; while (held.length < 50) { held.push(held.length + n); yield held[held.length - 1]; } }
  function waste(n) { const all = []; for (let i = 0; i < n; i++) all.push(digits(i)); return all; }
  function sum(all) { let total = 0; for (const each of all) total = (total * 3 + each.length) % 1000003; return total; }
  /** Its caller's variables refer to older objects while the loop in here collects. */
  function inner(n, text) {
    let last = { n: n, before: null }, line = "";
    for (let i = 0; i < 40; i++) {
      last = { n: i, before: i % 9 ? last : null };
      line = (i % 7 ? line : "") + digits(i);
      wasted = waste(n % 50);
    }
    let depth = 0;
    for (let at = last; at !== null; at = at.before) depth = depth * 2 + at.n;
    return depth + line.length + text.length;
  }
  function fail(n) { for (let i = 0; i < 20; i++) { wasted = waste(30); if (i === n % 20) throw new Shape(n); } return 0; }
  function step(i, held) {
    const kept = new Shape(i), next = counter(i);
    switch (i % 8) {
      case 0: state.text = (state.text.length > 300 ? "" : state.text) + digits(i); break;
      case 1: state.cells[i % 17] = [digits(i), i, { back: state.cells[i % 5] ? state.cells[i % 5][0] : null }]; break;
      case 2: state.byName.set("k" + digits(i % 30), kept); break;
      case 3: global = { n: i, next: i % 64 === 3 ? null : global }; break;
      case 4: state.table["t" + digits(i % 20)] = next; break;
      case 5: try { fail(i); } catch (error) { state.shape = error; } break;
      case 6: held.push(inner(i, kept.name)); if (held.length > 20) held.splice(0, 15); break;
      default: for (const each of generate(i)) held.push(each); held.length = 5;
    }
    return kept.size() + next() + next();
  }
  function digest(held) {
    let total = sum(held.map(digits)) + state.text.length + state.shape.size();
    for (const cell of state.cells) if (cell) total = (total * 3 + cell[0].length + cell[1] + (cell[2].back ? cell[2].back.length : 0)) % 1000003;
    for (const [name, shape] of state.byName) total = (total * 3 + name.length + shape.size()) % 1000003;
    for (let at = global; at !== null; at = at.next) total = (total * 3 + at.n) % 1000003;
    for (let i = 0; i < 20; i++) { const next = state.table["t" + digits(i)]; if (next) total = (total * 3 + next()) % 1000003; }
    return total;
  }
  function run(n) {
    let total = 0, held = [1, 2, 3], previous = "";
    const own = counter(5), first = new Shape(7);
    for (let i = 0; i < n; i++) {
      const text = digits(i) + previous;
      total = (total * 3 + step(i, held)) % 1000003;
      if (i % 10 === 0) for (let j = 0; j < 5; j++) { held = held.concat([j]); if (held.length > 30) held = held.slice(20); }
      previous = text.length > 40 ? "" : text;
      total = (total + own() + previous.length + first.size()) % 1000003;
      if (i % 100 === 0) total = (total + digest(held)) % 1000003;
    }
    return total;
  }`;

describe("#9466 a loop that runs in one call", () => {
  it("agrees with JavaScript, whatever its passes keep, and its memory stays level", { timeout: 60_000 }, async () => {
    const { run, memory } = await compiledForLinearMemory(`${SOURCE}\nexport { run };`, ["run"]);
    const expected = new Function(`${SOURCE} return { run };`)() as Exports;
    for (const n of [1, 500, 20_000]) expect([n, run!(n)]).toEqual([n, expected.run!(n)]);
    expect(memory.buffer.byteLength).toBeLessThan(80 * MEGABYTE);
  });

  /** Each pass replaces one of the objects that stay, so no pass can give its memory back by itself. */
  it.each([
    ["small", 40, 400_000],
    ["large", 300_000, 400],
  ])("replaces %s objects in a list and collects the old ones", async (_, size, passes) => {
    const source = `function run(n) {
      const kept = [];
      let total = 0;
      for (let i = 0; i < n; i++) {
        kept[i % 4] = new Array(${size}).fill(i);
        total = (total * 3 + kept[(i * 7) % kept.length][${size - 1}]) % 1000003;
      }
      return total;
    }`;
    const { run, memory } = await compiledForLinearMemory(`${source}\nexport { run };`, ["run"]);
    const expected = new Function(`${source} return run;`)() as (n: number) => number;
    for (const n of [passes, 10, passes]) expect(run!(n)).toBe(expected(n));
    expect(memory.buffer.byteLength).toBeLessThan(120 * MEGABYTE);
  });

  /** Each pass takes twice the memory of the last one, so the second collection finds the block in the middle. */
  it("makes no new object in a free block of the time before", async () => {
    const source = `
      let last = [];
      function D(a, b) { this.a = a; this.b = b; }
      function sum(d) { return d.a + d.b; }
      function step(i) {
        var d = new D(i, 1);
        last = new Array(1 << i % 22).fill(i);
        return sum(d) + last[last.length - 1];
      }
      function run(n) {
        let total = 0;
        for (let i = 0; i < n; i++) total = (total * 3 + step(i)) % 1000003;
        return total;
      }`;
    const { run } = await compiledForLinearMemory(`${source}\nexport { run };`, ["run"]);
    expect(run!(66)).toBe((new Function(`${source} return run;`)() as (n: number) => number)(66));
  });
});

describe("#9466 a loop that runs while the page calls the program", () => {
  const PROGRAM = `
const button = document.createElement("button");
document.body.appendChild(button);
const kept = [];
export function keep(value) { kept.push(value); return kept.length; }
export function keptAt(index) { return kept[index]; }
export function run(passes) {
  let last = [];
  let sum = 0;
  for (let i = 0; i < passes; i++) {
    last = [i, last.length, { i }];
    sum += last[2].i;
    if (i % 100000 === 0) button.click();
  }
  return sum + last[0];
}
`;

  it("collects, and the call can end", { timeout: 60_000 }, async () => {
    const { api, button, bytes } = (await linearProgramOnPage(PROGRAM))();
    let count = 0;
    button.addEventListener("click", () => expect(api.keep!({ count })).toBe(++count));
    for (let round = 0; round < 3; round++) expect(api.run!(500_000)).toBe((499_999 * 500_000) / 2 + 499_999);
    for (let index = 0; index < count; index++) expect(api.keptAt!(index)).toEqual({ count: index });
    expect(count).toBe(15);
    expect(bytes()).toBeLessThan(64 * 2 ** 20);
  });
});
