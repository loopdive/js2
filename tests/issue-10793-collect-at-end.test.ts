// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10793: beside much that is in use, a function that ends leaves its garbage until the heap is three times as large. */
import { expect, it } from "vitest";
import { compiledForLinearMemory } from "./helpers/linear-memory.js";

const MEGABYTE = 2 ** 20;

const SOURCE = `
  let kept = [];
  const older = { list: null };
  function build(n, k) {
    const all = [];
    for (let i = 0; i < n; i++) all.push({ a: i + k, b: "x" + i });
    return all;
  }
  function keep(n) { kept = build(n, 0); return kept.length; }
  function phase(n) {
    older.list = build(n, 1);
    const last = older.list[n - 1].a;
    older.list = null;
    return last;
  }
  export { keep, phase };`;

it("collects at the end of a function once the heap is three times what is in use", { timeout: 60_000 }, async () => {
  const { memory, ...run } = await compiledForLinearMemory(SOURCE, ["keep", "phase"]);
  // Behind the end of the heap everything is zero.
  const megabytes = () => (new Uint32Array(memory.buffer).findLastIndex((word) => word !== 0) * 4) / MEGABYTE;
  const phases = (times: number) => {
    for (let i = 0; i < times; i++) expect(run.phase!(650_000)).toBe(650_000);
    return megabytes();
  };
  expect(run.keep!(500_000)).toBe(500_000);
  const inUse = megabytes();
  // One of them makes more than what is in use, but not twice as much.
  expect(phases(1)).toBeGreaterThan(1.2 * inUse);
  // Together the calls make more than 700 MB of garbage.
  expect(phases(8)).toBeLessThan(3.5 * inUse);
});
