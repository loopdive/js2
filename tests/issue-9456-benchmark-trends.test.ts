// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9456) The trends of the benchmark page show the runs that can be compared with today's.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { microTrend } from "../website/components/benchmark-programs.js";

const compilerPaths = { "gc-native": "prepared-ir" };
const run = (day: number, times: object, more: object = { compilerPaths }) => ({
  timestamp: `2026-12-0${day}T00:00:00Z`,
  benchmarks: { "a/x": times },
  ...more,
});
const speeds = (history: object[], build = "WasmGC") =>
  microTrend(history, "a/x", build).map(({ speed }: { speed: number }) => speed);

describe("#9456 trends of the benchmark page", () => {
  it("leaves out the runs of the former compiler path", () => {
    const old = run(1, { js: 1, "gc-native": 100 }, {});
    const now = [2, 4].map((day) => run(day, { js: 1, "gc-native": day }));
    expect(microTrend([old, old, ...now], "a/x", "WasmGC")).toEqual([
      { time: Date.UTC(2026, 11, 2), speed: 0.5 },
      { time: Date.UTC(2026, 11, 4), speed: 0.25 },
    ]);
  });

  it("does not take a faster machine for a faster compiler", () => {
    expect(speeds([run(1, { js: 2, "gc-native": 4 }), run(2, { js: 1, "gc-native": 2 })])).toEqual([0.5, 0.5]);
  });

  it("starts each build where it was first measured", () => {
    const history = [run(1, { js: 1 }), run(2, { js: 1, "gc-native": 4 }), run(3, { js: 1, "linear-memory": 2 })];
    expect(speeds(history)).toEqual([0.25]);
    expect(speeds(history, "Linear memory")).toEqual([0.5]);
  });

  it("reads the published history", () => {
    const history = JSON.parse(readFileSync(join(import.meta.dirname, "../benchmarks/results/history.json"), "utf8"));
    const trend = microTrend(history, "string/split", "WasmGC");
    expect(trend.at(-1).time).toBe(Date.parse(history.at(-1).timestamp));
  });
});
