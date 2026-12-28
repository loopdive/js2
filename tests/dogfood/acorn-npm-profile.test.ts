// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it, vi } from "vitest";
import { blockOrder, loadNpmInput, npmParse } from "./acorn-prepared-paired.mjs";
import { NPM_COMPAT_PERF_BENCHMARK_EXPORT as entry } from "./npm-compat-perf-specs.mjs";

it("invokes exactly one npm iteration per sample and refuses a different or instrumented driver", () => {
  const batch = vi.fn((iterations: number) => 422 * iterations);
  const parse = npmParse({ [entry]: batch });
  expect(batch).not.toHaveBeenCalled();
  expect(parse()).toBe(422);
  expect(batch.mock.calls).toEqual([[1]]);
  expect(() => npmParse({ parseSelf: batch })).toThrow(/npm benchmark export/);
  expect(() => npmParse({ [entry]: batch, __training_if_counts: {} })).toThrow(/instrumented/);
  expect(() => npmParse({ [entry]: batch, __js2_guarded_hit_1: 0 })).toThrow(/instrumented/);
  expect(() => npmParse({ [entry]: () => 422 })).toThrow(/only argument/);
  expect(batch).toHaveBeenCalledTimes(1);
});

it("rejects a fixed result and restores the requested input on the same instance", () => {
  let loaded = "";
  const instance = {
    resetSource: () => (loaded = ""),
    appendSourceUnit: (unit: number) => (loaded += String.fromCharCode(unit)),
    finishSource: () => loaded.length,
  };
  const input = "const π = 3; π;";
  expect(() => loadNpmInput(instance, input, () => 422)).toThrow(/ignored/);
  loadNpmInput(instance, input, () => (loaded === "export const probe = 1;" ? 1 : 0));
  expect(loaded).toEqual(input);
});

it.each([2, 3, 4, 7, 16])("balances positions and direct predecessors for %i lanes", (size) => {
  const names = Array.from({ length: size }, (_, i) => String(i));
  const cycle = 2 * size;
  const rows = Array.from({ length: cycle }, (_, i) => blockOrder(names, i, true));
  for (const [i, row] of rows.entries()) {
    expect(new Set(row)).toEqual(new Set(names));
    expect(blockOrder(names, cycle + i, true)).toEqual(row);
  }
  for (const name of names) {
    for (let i = 0; i < size; i++) expect(rows.filter((row) => row[i] === name)).toHaveLength(2);
    for (const other of names) {
      if (other !== name) expect(rows.filter((row) => row[row.indexOf(name) + 1] === other)).toHaveLength(2);
    }
  }
});

it("retains the original rotation and reversal for parseSelf", () => {
  const names = ["a", "b", "c", "d"];
  expect(blockOrder(names, 1, false)).toEqual(["b", "c", "d", "a"]);
  expect(blockOrder(names, 5, false)).toEqual(["a", "d", "c", "b"]);
});
