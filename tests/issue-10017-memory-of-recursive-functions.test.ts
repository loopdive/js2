// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10017) Linear memory frees what a recursive function no longer keeps when it ends, while its callers are active.
import { describe, expect, it } from "vitest";
import { linearProgramOnPage } from "./helpers/linear-page-program.js";
import { compiledForLinearMemory } from "./helpers/linear-memory.js";
import type { Exports } from "./helpers/neutral-programs.js";

const MEGABYTE = 2 ** 20;

/** Runs `run(n)` of the program for each `n` on linear memory and in JavaScript. Answers the bytes of the memory. */
async function agree(source: string, inputs: readonly number[]): Promise<number> {
  const { run, memory } = await compiledForLinearMemory(`${source}\nexport { run };`, ["run"]);
  const expected = new Function(`${source} return { run };`)() as Exports;
  for (const n of inputs) expect([n, run!(n)]).toEqual([n, expected.run!(n)]);
  return memory.buffer.byteLength;
}

/**
 * No loop of the program allocates here, so only the recursive functions free memory. What a leaf leaves behind lies in
 * a global, an older object, a closure, a map, an exception or a variable of a function that is still active.
 */
const KEEPING = `
  function digits(n) { return "" + n; }
  function Shape(n) { this.n = n; this.name = "s" + digits(n); }
  const size = (shape) => shape.n + shape.name.length;
  const state = { text: "", cells: [], byName: new Map(), shape: new Shape(1), table: {} };
  let chain = { n: 0, next: null }, calls = 0;
  function counter(n) { let held = { n: n }; return function () { held = { n: held.n + 1 }; return held.n; }; }
  function fail(n, depth) { if (depth === 0) throw new Shape(n); return fail(n, depth - 1) + depth; }
  function leaf(i, held) {
    const kept = new Shape(i), next = counter(i);
    const waste = { i: i, text: digits(i) + ":" + digits(i * 7), parts: [i, i + 1, digits(i)] };
    switch (i % 8) {
      case 0: state.text = (state.text.length > 300 ? "" : state.text) + digits(i); break;
      case 1: state.cells[i % 17] = [digits(i), i, { back: state.cells[i % 5] ? state.cells[i % 5][0] : null }]; break;
      case 2: state.byName.set("k" + digits(i % 30), kept); break;
      case 3: chain = { n: i, next: i % 64 === 3 ? null : chain }; break;
      case 4: state.table["t" + digits(i % 20)] = next; break;
      case 5: try { fail(i, 3); } catch (error) { state.shape = error; } break;
      default: held.push(waste.text);
    }
    return (size(kept) + next() + next() + waste.parts[2].length) % 1000003;
  }
  function digest(at, i) {
    if (at) return (digest(at.next, i) * 3 + at.n) % 1000003;
    if (i === 0) return state.text.length + size(state.shape);
    const cell = state.cells[i % 17], shape = state.byName.get("k" + digits(i)), next = state.table["t" + digits(i)];
    return (digest(null, i - 1) * 3 + (cell ? cell[0].length + cell[1] + (cell[2].back ? cell[2].back.length : 0) : 0) +
      (shape ? size(shape) : 0) + (next ? next() : 0)) % 1000003;
  }`;

describe("#10017 what a recursive call leaves behind", () => {
  it("stays where something still refers to it, and nothing else does", { timeout: 60_000 }, async () => {
    const source = `${KEEPING}
      function work(from, to, held) {
        const own = new Shape(from);
        if (to - from === 1) return leaf(from, held);
        const middle = (from + to) >> 1, mine = [];
        const left = work(from, middle, mine), text = digits(left);
        const right = work(middle, to, ++calls % 3 ? mine : held);
        const last = mine.length ? mine[mine.length - 1] : "";
        return (left * 3 + right + text.length + size(own) + last.length + (last ? last.charCodeAt(0) : 0) +
          (to - from === 1024 ? digest(chain, 30) : 0)) % 1000003;
      }
      function run(n) { return work(0, n, []); }`;
    expect(await agree(source, [1, 1000, 65_536, 65_536])).toBeLessThan(24 * MEGABYTE);
  });

  /** Each kind of result, and how the caller reads it after it has allocated something else. */
  it.each([
    [
      "an object",
      "{ n: a.n + b.n, before: a.before ? null : a }",
      "{ n: i, before: null }",
      "r.n + (r.before ? r.before.n : 0)",
    ],
    ["an array", "[a[0] + b[0], a[1], b[1]]", '[i, "x" + i]', "r[0] + r[1].length + r[r.length - 1].length"],
    ["a text", "(a + b).slice(-30)", '"" + i', "r.length + r.charCodeAt(r.length >> 1)"],
    ["a function", "((x) => () => x() + b() % 7)(a)", "((x) => () => x.i)({ i: i })", "r()"],
    ["any value", "i % 3 ? a : { v: b }", 'i % 2 ? i : "t" + i', '(typeof r === "object" ? 1 : ("" + r).length)'],
  ])("is still there when it is %s that the call returns", { timeout: 60_000 }, async (_, inner, leaf, read) => {
    const depth = inner.includes("=>") ? 8 : 15;
    const source = `
      function make(i, depth) {
        if (depth === 0) return ${leaf};
        const a = make(i * 2, depth - 1), b = make(i * 2 + 1, depth - 1);
        return ${inner};
      }
      function sum(i, end) {
        if (end - i > 1) return (sum(i, (i + end) >> 1) * 3 + sum((i + end) >> 1, end)) % 1000003;
        const r = make(i, ${depth}), other = { text: "o" + i };
        return (${read}) + other.text.length;
      }
      function run(n) { return sum(0, n); }`;
    expect(await agree(source, [1, 2 ** (18 - depth)])).toBeLessThan(24 * MEGABYTE);
  });

  it("goes in functions that call each other, too", async () => {
    const source = `
      function even(n, list) { return n === 0 ? list.length : odd(n - 1, [list[1], n]) + odd(n - 1, [n, list[0]]) % 5; }
      function odd(n, list) { return n === 0 ? list[0] : (even(n - 1, [n, list[1]]) + even(n - 1, list.slice(1))) % 1000003; }
      function run(n) { return even(n, [1, 2]); }`;
    expect(await agree(source, [3, 18])).toBeLessThan(8 * MEGABYTE);
  });

  /** A loop around the calls has a region, which notes what the calls write into older objects. */
  it("agrees with a loop that gives its own memory back", { timeout: 60_000 }, async () => {
    const source = `${KEEPING}
      function work(from, to, held) {
        if (to - from === 1) return leaf(from, held);
        const middle = (from + to) >> 1;
        let total = 0;
        for (let i = 0; i < 2; i++) total = (total * 3 + (i ? work(middle, to, held) : work(from, middle, held))) % 1000003;
        return total;
      }
      function run(n) {
        let total = 0;
        for (let i = 0; i < 40; i++) {
          const held = [];
          total = (total * 3 + work(i * n, i * n + n, held) + held.length + held[held.length - 1].length) % 1000003;
          if (i % 7 === 0) total = (total + digest(chain, 30)) % 1000003;
        }
        return total;
      }`;
    expect(await agree(source, [10, 3000])).toBeLessThan(24 * MEGABYTE);
  });

  it("makes no new object in a free block of the time before", async () => {
    const source = `
      function D(a, b) { this.a = a; this.b = b; }
      function sum(d, times) { return times === 0 ? d.a + d.b : sum(d, times - 1); }
      function work(from, to) {
        var d = new D(from, to);
        const own = [sum(d, 2), "w" + from];
        if (to - from === 1) return own[0];
        const middle = (from + to) >> 1;
        return (work(from, middle) * 3 + work(middle, to) + sum(d, 2) + own[1].length) % 1000003;
      }
      function run(n) { return work(0, n); }`;
    expect(await agree(source, [5, 100_000, 100_000])).toBeLessThan(12 * MEGABYTE);
  });

  /**
   * Thrown out of the loop, the exception leaves its region open. The list moves over the block of that region, which holds
   * three addresses. The numbers are such that a write into an older object would then take one of them for its own.
   */
  it("ends the region of a loop that an exception left", async () => {
    const source = `
      const state = { last: null };
      function fail(n) {
        let size = n;
        for (let i = 0; ; i++) { if (i === 5000) throw size; size += [i, "w" + i].length; }
      }
      function waste(n) { return n === 0 ? 0 : [n, "w" + n].length + waste(n - 1); }
      function wasteMuch(times) { return times === 0 ? 0 : waste(1000) + wasteMuch(times - 1); }
      function numbers(depth, value) {
        if (depth > 0) return numbers(depth - 1, value);
        try { fail(1); } catch (error) { wasteMuch(60); }
        return new Array(200000).fill(value);
      }
      function run(n) {
        const older = { newer: null }, value = n % 2 ? 5e-315 : 1.5, list = numbers(2, value);
        older.newer = { n: n };
        state.last = older;
        let count = 0;
        for (let i = 0; i < list.length; i++) if (list[i] === value) count++;
        return count;
      }`;
    await agree(source, [1, 2]);
  });

  it("stays when the page calls the program in between", { timeout: 60_000 }, async () => {
    const { api, button, bytes } = (
      await linearProgramOnPage(`
const button = document.createElement("button");
document.body.appendChild(button);
const kept = [];
export function keep(value) { kept.push(value); return kept.length; }
export function keptAt(index) { return kept[index]; }
function work(from, to) {
  const own = [from, "w" + from];
  if (to - from === 1) { if (from % 50000 === 0) button.click(); return own[1].length; }
  const middle = (from + to) >> 1;
  return work(from, middle) + work(middle, to) + own[0] % 2;
}
export function run(n) { return work(0, n); }
`)
    )();
    let count = 0;
    button.addEventListener("click", () => expect(api.keep!({ count })).toBe(++count));
    const answers = [1, 2, 3].map(() => api.run!(200_000));
    expect(new Set(answers).size).toBe(1);
    expect(count).toBe(12);
    for (let index = 0; index < count; index++) expect(api.keptAt!(index)).toEqual({ count: index });
    expect(bytes()).toBeLessThan(24 * MEGABYTE);
  });
});
