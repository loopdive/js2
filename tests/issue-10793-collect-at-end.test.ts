// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10793: beside much that is in use, a function that ends leaves its garbage until the heap is four times as large, and
 * above 1 GB (#10896) until it is half as large again.
 */
import { expect, it } from "vitest";
import { compiledForLinearMemory } from "./helpers/linear-memory.js";

const MEGABYTE = 2 ** 20;

const SOURCE = `
  let kept = [], bytes = null;
  const older = { list: null };
  function build(n, k) {
    const all = [];
    for (let i = 0; i < n; i++) all.push({ a: i + k, b: "x" + i });
    return all;
  }
  function keep(n) { kept = build(n, 0); return kept.length; }
  // Nothing writes the zeros, so they take addresses, but no memory of the machine.
  function zeros(n) {
    const all = [];
    for (let i = 0; i < n; i++) { const part = new Uint8Array(${10 * MEGABYTE}); part[${10 * MEGABYTE - 1}] = 1; all.push(part); }
    return all;
  }
  function keepZeros(n) { bytes = zeros(n); return n; }
  function phaseOfZeros(n) {
    older.list = zeros(n);
    const last = older.list[n - 1][${10 * MEGABYTE - 1}];
    older.list = null;
    return last;
  }
  function phase(n) {
    older.list = build(n, 1);
    const last = older.list[n - 1].a;
    older.list = null;
    return last;
  }
  export { keep, keepZeros, phase, phaseOfZeros };`;

async function program() {
  const { memory, ...run } = await compiledForLinearMemory(SOURCE, ["keep", "keepZeros", "phase", "phaseOfZeros"]);
  // Behind the end of the heap everything is zero.
  const megabytes = () => (new Uint32Array(memory.buffer).findLastIndex((word) => word !== 0) * 4) / MEGABYTE;
  const phases = (times: number) => {
    for (let i = 0; i < times; i++) expect(run.phase!(650_000)).toBe(650_000);
    return megabytes();
  };
  return { run, megabytes, phases };
}

it("collects at the end of a function once the heap is four times what is in use", { timeout: 60_000 }, async () => {
  const { run, megabytes, phases } = await program();
  expect(run.keep!(500_000)).toBe(500_000);
  const inUse = megabytes();
  // One of them makes more than what is in use, but not twice as much.
  expect(phases(1)).toBeGreaterThan(1.2 * inUse);
  // Together the calls make more than 700 MB of garbage.
  expect(phases(8)).toBeLessThan(4.5 * inUse);
});

it("leaves what was in use at a collection in the loop before, if the heap is large (#10896)", async () => {
  const { run, megabytes } = await program();
  run.keepZeros!(30);
  expect(megabytes()).toBeLessThan(310);
  const sizes = Array.from({ length: 6 }, () => [run.phaseOfZeros!(90), megabytes()]);
  for (const [last, size] of sizes) {
    expect(last).toBe(1);
    expect(size).toBeGreaterThan(1150);
    // Together the calls make 5,400 MB of garbage.
    expect(size).toBeLessThan(1800);
  }
}, 60_000);
