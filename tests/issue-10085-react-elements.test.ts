// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { mergeNpmCompatPartials } from "../scripts/lib/npm-compat-partials.mjs";
import { packagePerfRecord } from "../scripts/lib/npm-compat-perf.mjs";
import { getNpmCompatPerfSpec } from "./dogfood/npm-compat-perf-specs.mjs";
// @ts-expect-error — plain JS module without type declarations
import { npmPrograms } from "../website/components/npm-compat-data.js";

const spec = getNpmCompatPerfSpec("react");
const generatedAt = "2026-12-27T00:00:00Z";
const previous = {
  generatedAt: "2026-12-26T00:00:00Z",
  packages: { react: { standalone: { dynamic: 3 } } },
};
const existingHistory = { schemaVersion: 1, runs: [previous] };

function aggregate(standaloneDynamic: object) {
  const perf = packagePerfRecord(spec.sampleOp, { standaloneDynamic }, spec.workloadId);
  return mergeNpmCompatPartials([{ packages: [{ name: "react", perf }] }], {
    generatedAt,
    existingHistory,
    expectedNames: ["react"],
  });
}

function ratios(pkg: object, history: object): number[] {
  const [program] = npmPrograms({ generatedAt, packages: [pkg] }, { history });
  const lane = program.lanes.find(({ build }: { build: string }) => build === "WasmGC");
  return (lane?.trend ?? []).map(({ speed }: { speed: number }) => speed);
}

describe("#10085 the history of a changed workload", () => {
  it("keeps the import probe in the archive and displays only the selected operation", () => {
    const { summary, perfRows, perfHistory } = aggregate({ status: "measured", ratio: 0.5 });
    expect(perfRows[0].workloadId).toBe(spec.workloadId);
    expect(perfHistory.runs).toHaveLength(2);
    expect(perfHistory.runs[0]).toEqual(previous);
    expect(perfHistory.runs[1].packages.react.workloadId).toBe(spec.workloadId);
    expect(ratios(summary.packages[0], perfHistory)).toEqual([0.5]);
    const failed = aggregate({ status: "compile-error" }).summary.packages[0];
    expect(ratios(failed, perfHistory)).toEqual([0.5]);
    expect(ratios({ name: "react", perf: { workloadId: "react-elements-v2", lanes: {} } }, perfHistory)).toEqual([]);
    expect(ratios({ name: "react", perf: { lanes: {} } }, perfHistory)).toEqual([3]);
  });

  it("does not substitute old speeds for a failed or stale first measurement", () => {
    const { summary, perfRows, perfHistory } = aggregate({ status: "compile-error" });
    expect(perfRows).toEqual([]);
    expect(perfHistory).toEqual(existingHistory);
    expect(ratios(summary.packages[0], perfHistory)).toEqual([]);
    const measured = aggregate({ status: "measured", ratio: 0.5 });
    const stale = mergeNpmCompatPartials([], {
      expectedNames: ["react"],
      existingHistory,
      existingPackages: measured.summary.packages,
      allowStaleFallback: true,
    });
    expect(stale.perfHistory).toEqual(existingHistory);
    expect(ratios(stale.summary.packages[0], stale.perfHistory)).toEqual([]);
  });
});
