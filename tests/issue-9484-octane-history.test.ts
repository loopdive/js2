// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9484) The published Octane file keeps the runs before it, and the benchmark page draws them as a trend.
import { expect, it } from "vitest";
import { MANIFEST } from "../benchmarks/octane/fetch.mjs";
import { publishedOctane } from "../benchmarks/octane/publish.mjs";
import { octane } from "../website/components/benchmark-programs.js";

/** A run of all programs in which js2 needs `wasmUs` and V8 1; only `bench` runs on js2. */
const report = (day: number, wasmUs: number, bench = "richards") => ({
  generatedAt: `2026-12-${day}T00:00:00.000Z`,
  js2Commit: "c".repeat(40),
  machine: { node: "v25" },
  rows: Object.keys(MANIFEST.benchmarks).flatMap((name) => [
    { bench: name, lane: "node", minUsPerRun: 1, coldUs: 1 },
    name === bench
      ? { bench: name, lane: "ir", minUsPerRun: wasmUs, coldUs: 1 }
      : { bench: name, lane: "ir", error: "unreachable" },
  ]),
});
const withoutHistory = ({ history: _, ...document }: ReturnType<typeof publishedOctane>) => document;

it("carries the earlier runs on, starting with a file that has no history yet", () => {
  const first = withoutHistory(publishedOctane(report(10, 4), { programs: [] }));
  const second = publishedOctane(report(11, 2), first);
  const third = publishedOctane(report(12, 1), second);
  expect(third.history).toEqual([
    {
      generatedAt: first.generatedAt,
      js2Commit: first.js2Commit,
      programs: [{ name: "Richards", wasmUs: 4, jsUs: 1 }],
    },
    {
      generatedAt: second.generatedAt,
      js2Commit: first.js2Commit,
      programs: [{ name: "Richards", wasmUs: 2, jsUs: 1 }],
    },
  ]);
  expect(publishedOctane(report(12, 1), third).history).toEqual(third.history);

  const [{ programs }] = octane([third]);
  expect(programs[0].name).toBe("Richards");
  expect(programs[0].lanes[0].trend.map(({ speed }: { speed: number }) => speed)).toEqual([0.25, 0.5, 1]);
});

it("leaves out a run in which no program ran, and starts a trend where a program first ran", () => {
  const nothing = publishedOctane(report(10, 4, "none"), { programs: [] });
  const splay = publishedOctane(report(11, 4, "splay"), nothing);
  const richards = publishedOctane(report(12, 2), splay);
  expect(richards.history.map(({ generatedAt }: { generatedAt: string }) => generatedAt)).toEqual([splay.generatedAt]);
  expect(octane([richards])[0].programs[0].lanes[0].trend).toHaveLength(1);
});
