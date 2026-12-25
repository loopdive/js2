// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9456) The trends of the benchmark page show the runs that can be compared with today's.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { trends } from "../website/components/benchmark-trends.js";

const compilerPaths = { "gc-native": "prepared-ir" };
const run = (day: number, benchmarks: object, more: object = { compilerPaths }) => ({
  timestamp: `2026-12-${day}T00:00:00Z`,
  benchmarks,
  ...more,
});

describe("#9456 trends of the benchmark page", () => {
  it("leaves out the runs of the former compiler path", () => {
    const old = run(1, { "a/x": { js: 1, "gc-native": 100 } }, {});
    const now = [2, 3].map((day) => run(day, { "a/x": { js: 1, "gc-native": day } }));
    const { runs, programs } = trends([old, old, ...now]);
    expect(runs).toEqual(now);
    expect(programs).toEqual([
      { name: "a/x", lanes: { js: [1, 1], "linear-memory": [undefined, undefined], "gc-native": [2, 3] }, change: 0.5 },
    ]);
  });

  it("does not take a faster machine for a faster compiler", () => {
    const { programs } = trends([
      run(1, { "a/x": { js: 2, "gc-native": 4 } }),
      run(2, { "a/x": { js: 1, "gc-native": 2 } }),
    ]);
    expect(programs[0]!.change).toBe(0);
  });

  it("starts a program where it was first measured, and shows none without two runs of WasmGC", () => {
    const { programs } = trends([
      run(1, { "a/late": { js: 1 }, "a/js": { js: 1 } }),
      run(2, { "a/late": { js: 1, "gc-native": 4 }, "a/js": { js: 1 }, "a/once": { js: 1, "gc-native": 1 } }),
      run(3, { "a/late": { js: 1, "gc-native": 2 }, "a/js": { js: 1 } }),
    ]);
    expect(programs.map(({ name, change }) => [name, change])).toEqual([["a/late", -0.5]]);
  });

  it("reads the published history", () => {
    const history = JSON.parse(readFileSync(join(import.meta.dirname, "../benchmarks/results/history.json"), "utf8"));
    const { runs, programs } = trends(history);
    expect(runs.at(-1)).toBe(history.at(-1));
    expect(programs.length).toBeGreaterThan(20);
  });
});
