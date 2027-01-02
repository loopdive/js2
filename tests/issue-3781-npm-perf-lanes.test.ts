// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { performance } from "node:perf_hooks";
import { describe, expect, it, vi } from "vitest";

import {
  failedPerfLane,
  measureStandalonePerf,
  mergeNpmPerfHistory,
  npmPerfHistoryPoint,
  npmPerfRows,
  packagePerfRecord,
} from "../scripts/lib/npm-compat-perf.mjs";

const FAST_TIMING = {
  calibrationMs: 1,
  targetMs: 2,
  prewarmIterations: 1,
  warmupRounds: 0,
  measuredRounds: 3,
};

describe("#3781 npm performance harness placement", () => {
  it("gives Wasm and Node the same batched loop scope and divides by its operation count", async () => {
    const wasmBatchSizes: number[] = [];
    const nodeBatchSizes: number[] = [];
    const result = await measureStandalonePerf(
      "increment",
      (iterations: number) => {
        wasmBatchSizes.push(iterations);
        return iterations;
      },
      (iterations: number) => {
        nodeBatchSizes.push(iterations);
        return iterations;
      },
      FAST_TIMING,
    );

    expect(result.status).toBe("measured");
    expect(result.placement).toBe("standalone");
    expect(result.inputMode).toBe("compile-time-static");
    expect(result.measuredRounds).toBe(3);
    expect(result.wasmSamplesUs).toHaveLength(3);
    expect(wasmBatchSizes.filter((size) => size === result.iters)).toHaveLength(3);
    expect(nodeBatchSizes.filter((size) => size === result.iters)).toHaveLength(3);
  });

  it("reports a standalone runtime input separately from a compile-time-static standalone input", async () => {
    const result = await measureStandalonePerf(
      "runtime-selected increment",
      (iterations) => iterations,
      (iterations) => iterations,
      {
        ...FAST_TIMING,
        inputMode: "runtime-dynamic",
      },
    );

    expect(result.placement).toBe("standalone");
    expect(result.inputMode).toBe("runtime-dynamic");
  });

  it("emits a distinct chart row for standalone runtime-dynamic work", () => {
    const measured = {
      status: "measured",
      placement: "standalone",
      inputMode: "runtime-dynamic",
      sampleOp: "op",
      wasmUs: 2,
      nodeUs: 1,
      wasmStdUs: 0.1,
      nodeStdUs: 0.1,
      ratio: 0.5,
      ratioStd: 0.01,
      iters: 10,
      warmupRounds: 2,
      measuredRounds: 9,
      wasmSamplesUs: [2],
      nodeSamplesUs: [1],
      optimizationLevel: 4,
      optimizationVerified: true,
      optimizationOmittedPasses: ["flatten"],
    };
    const perf = packagePerfRecord("op", {
      standalone: failedPerfLane("standalone", "compile-error", "not run"),
      standaloneDynamic: measured,
    });
    const rows = npmPerfRows([{ name: "pkg", entryFile: "index.js", perf }]);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: "pkg · standalone · runtime dynamic",
      path: "index.js#standaloneDynamic",
      harnessPlacement: "standalone",
      inputMode: "runtime-dynamic",
      wasmOptimized: true,
      wasmOptimizeLevel: 4,
      wasmOmittedPasses: ["flatten"],
    });
  });

  it("keeps native, linear memory and standalone results separate in the chart and history", () => {
    const lane = (placement: string, ratio: number) => ({
      status: "measured",
      placement,
      inputMode: "runtime-dynamic",
      wasmUs: 1 / ratio,
      nodeUs: 1,
      ratio,
    });
    const perf = packagePerfRecord("op", {
      standaloneDynamic: lane("standalone", 0.4),
      linearDynamic: lane("linear", 0.5),
      nativeDynamic: lane("native", 0.75),
    });
    const packages = [{ name: "pkg", entryFile: "index.js", perf }];

    expect(npmPerfRows(packages).map((row) => [row.name, row.harnessPlacement])).toEqual([
      ["pkg · standalone · runtime dynamic", "standalone"],
      ["pkg · linear memory · runtime dynamic", "linear"],
      ["pkg · native · runtime dynamic", "native"],
    ]);
    expect(npmPerfHistoryPoint(packages, "2026-12-25T00:00:00.000Z").packages).toEqual({
      pkg: { jsHost: {}, standalone: { dynamic: 0.4 }, linear: { dynamic: 0.5 }, native: { dynamic: 0.75 } },
    });
  });

  it("uses the native clock and rejects a different timed checksum", async () => {
    const timed = (checksum: (n: number) => number) =>
      measureStandalonePerf(
        "op",
        (n: number) => n,
        (n: number) => n,
        {
          ...FAST_TIMING,
          placement: "native",
          nativeBatch: (n: number) => ({ us: n === 1 ? 0 : 5, checksum: checksum(n) }),
        },
      );
    // The smaller calibration wins. Give Node a deterministic 1 µs clock
    // so that the native 5 µs measurement sets the 400-iteration limit.
    let ticks = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => ++ticks / 1000);
    try {
      expect(await timed((n) => n)).toMatchObject({ status: "measured", placement: "native", wasmUs: 5, iters: 400 });
      expect(await timed((n) => n + 1)).toMatchObject({
        status: "result-mismatch",
        placement: "native",
        diagnostic: expect.stringContaining("checksum mismatch: Native"),
      });
      const failed = { name: "pkg", perf: { lanes: { nativeDynamic: await timed(() => NaN) } } };
      expect(npmPerfRows([failed])).toEqual([]);
      expect(npmPerfHistoryPoint([failed], "2026-12-28T00:00:00Z").packages).toEqual({});
    } finally {
      clock.mockRestore();
    }
  });

  it("does not claim optimization without a verified compiler receipt", () => {
    const lane = {
      status: "measured",
      placement: "standalone",
      inputMode: "runtime-dynamic",
      sampleOp: "op",
      wasmUs: 2,
      nodeUs: 1,
      wasmStdUs: 0.1,
      nodeStdUs: 0.1,
      ratioStd: 0.01,
      warmupRounds: 2,
      measuredRounds: 9,
      optimizationLevel: 3,
    };
    const perf = packagePerfRecord("op", {
      standalone: failedPerfLane("standalone", "compile-error", "not run"),
      standaloneDynamic: lane,
    });

    expect(npmPerfRows([{ name: "pkg", entryFile: "index.js", perf }])[0]).toMatchObject({
      wasmOptimized: false,
      wasmOptimizeLevel: null,
    });
  });

  it("records static and dynamic history as separate scenarios", () => {
    const measured = (ratio: number, placement: string, inputMode: string) => ({
      status: "measured",
      placement,
      inputMode,
      ratio,
      wasmUs: 1 / ratio,
      nodeUs: 1,
    });
    const point = npmPerfHistoryPoint(
      [
        {
          name: "pkg",
          perf: {
            lanes: {
              jsHost: measured(0.5, "js-host", "runtime-dynamic"),
              standalone: measured(20, "standalone", "compile-time-static"),
              standaloneDynamic: measured(0.8, "standalone", "runtime-dynamic"),
            },
          },
        },
      ],
      "2026-07-30T00:00:00.000Z",
      "abc123",
      { optimizationLevels: { "js-host": 4, standalone: 3 } },
    );

    expect(point).toEqual({
      generatedAt: "2026-07-30T00:00:00.000Z",
      sourceRevision: "abc123",
      optimizationLevels: { "js-host": 4, standalone: 3 },
      packages: {
        pkg: {
          jsHost: { dynamic: 0.5 },
          standalone: { static: 20, dynamic: 0.8 },
        },
      },
    });
  });

  it("keeps legacy JS-host reports and replaces repeated revisions", () => {
    const legacy = npmPerfHistoryPoint(
      [{ name: "pkg", perf: { ratio: 0.25, wasmUs: 4, nodeUs: 1 } }],
      "2026-07-28T00:00:00.000Z",
      "same-revision",
    );
    const refreshed = npmPerfHistoryPoint(
      [{ name: "pkg", perf: { ratio: 0.5, wasmUs: 2, nodeUs: 1 } }],
      "2026-07-30T00:00:00.000Z",
      "same-revision",
    );
    const duplicateTimestamp = { ...refreshed, sourceRevision: "later-wrapper-commit" };
    const history = mergeNpmPerfHistory({ schemaVersion: 1, runs: [legacy] }, [refreshed, duplicateTimestamp]);

    expect(history.runs).toHaveLength(1);
    expect(history.runs[0].packages.pkg.jsHost.dynamic).toBe(0.5);
    expect(history.runs[0].sourceRevision).toBe("later-wrapper-commit");
  });
});
