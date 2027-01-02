// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9484) The published Octane file keeps the runs before it, and the benchmark page draws them as a trend.
import { expect, it } from "vitest";
import { MANIFEST } from "../benchmarks/octane/fetch.mjs";
import { publishedOctane } from "../benchmarks/octane/publish.mjs";
import { octane } from "../website/components/benchmark-programs.js";

const LANES = ["ir", "ir-linear", "native"];

/** A run of all programs in which js2 needs `wasmUs` for WasmGC, half of it for each next target, and V8 1. Only `bench` runs on js2. */
const report = (day: number, wasmUs: number, bench = "richards") => ({
  generatedAt: `2026-12-${day}T00:00:00.000Z`,
  js2Commit: "c".repeat(40),
  machine: { node: "v25" },
  rows: Object.keys(MANIFEST.benchmarks).flatMap((name) => [
    { bench: name, lane: "node", minUsPerRun: 1, coldUs: 1 },
    ...LANES.map((lane, index) =>
      name === bench
        ? { bench: name, lane, minUsPerRun: wasmUs / 2 ** index, coldUs: 1 }
        : { bench: name, lane, error: "unreachable" },
    ),
  ]),
});
const richards = (wasmUs: number) =>
  ["standalone", "linear", "native"].map((target, index) => ({
    name: "Richards",
    target,
    wasmUs: wasmUs / 2 ** index,
    jsUs: 1,
  }));
const withoutHistory = ({ history: _, ...document }: ReturnType<typeof publishedOctane>) => document;

it("carries the earlier runs on, starting with a file that has no history yet", () => {
  const first = withoutHistory(publishedOctane(report(10, 4), { programs: [] }));
  const second = publishedOctane(report(11, 2), first);
  const third = publishedOctane(report(12, 1), second);
  expect(third.history).toEqual([
    {
      generatedAt: first.generatedAt,
      js2Commit: first.js2Commit,
      programs: richards(4),
    },
    {
      generatedAt: second.generatedAt,
      js2Commit: first.js2Commit,
      programs: richards(2),
    },
  ]);
  expect(publishedOctane(report(12, 1), third).history).toEqual(third.history);

  const [{ programs }] = octane([third]);
  expect(programs[0].name).toBe("Richards");
  const speeds = programs[0].lanes.map(({ build, trend }: { build: string; trend: { speed: number }[] }) => [
    build,
    ...trend.map(({ speed }) => speed),
  ]);
  expect(speeds).toEqual([
    ["WasmGC", 0.25, 0.5, 1],
    ["Linear memory", 0.5, 1, 2],
    ["Native", 1, 2, 4],
  ]);
});

it("leaves out a run in which no program ran, and starts a trend where a program first ran", () => {
  const nothing = publishedOctane(report(10, 4, "none"), { programs: [] });
  const splay = publishedOctane(report(11, 4, "splay"), nothing);
  const last = publishedOctane(report(12, 2), splay);
  expect(last.history.map(({ generatedAt }: { generatedAt: string }) => generatedAt)).toEqual([splay.generatedAt]);
  expect(octane([last])[0].programs[0].lanes[0].trend).toHaveLength(1);
});

it("#11103 names the builds that LLVM did not optimize", () => {
  const run = report(13, 2);
  for (const row of run.rows)
    if (row.bench === "splay" && row.lane === "native") Object.assign(row, { optimizer: "llvm" });
  const ran = {
    ...run,
    rows: run.rows.map((row) => (row.bench === "splay" ? { ...row, minUsPerRun: 1, coldUs: 1 } : row)),
  };
  const [{ programs }] = octane([publishedOctane(ran, { programs: [] })]);
  const notes = Object.fromEntries(programs.map(({ name, note }: { name: string; note?: string }) => [name, note]));
  expect(notes.Splay).toBe("Not optimized by LLVM: Linear memory");
  expect(notes.Richards).toBe("Not optimized by LLVM: Linear memory, Native");
  expect(notes.Mandreel).toBeUndefined();
});
