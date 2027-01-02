// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { performance } from "node:perf_hooks";
import { describe, expect, it, vi } from "vitest";
import { measureStandalonePerf, npmPerfRows } from "../scripts/lib/npm-compat-perf.mjs";

const timing = {
  placement: "linear",
  inputMode: "runtime-dynamic",
  calibrationMs: 0,
  targetMs: 0,
  warmupRounds: 1,
  measuredRounds: 3,
};

describe("#9726 npm benchmark checksums", () => {
  it.each([
    [3, "warmup", 1],
    [4, "measure", 1],
    [5, "measure", 2],
    [6, "measure", 3],
  ] as const)("rejects a wrong Wasm result on invocation %i", async (badCall, phase, pair) => {
    // One probe and one calibration call precede the paired rounds.
    let calls = 0;
    const result = await measureStandalonePerf(
      "op",
      () => (++calls === badCall ? 2 : 1),
      () => 1,
      timing,
    );
    expect(calls).toBe(badCall);
    expect(result).toMatchObject({
      status: "result-mismatch",
      placement: "linear",
      inputMode: "runtime-dynamic",
      phase,
      pair,
      iters: 1,
      expectedChecksum: 1,
      actualChecksum: 2,
    });
    expect(result).not.toHaveProperty("ratio");
    expect(npmPerfRows([{ name: "sample", perf: { lanes: { linearDynamic: result } } }])).toEqual([]);
  });

  it.each([NaN, Infinity, -Infinity, undefined])("rejects equal invalid values (%s)", async (value) => {
    const result = await measureStandalonePerf(
      "op",
      () => value,
      () => value,
      timing,
    );
    const saved = JSON.parse(JSON.stringify(result));
    expect(saved.status).toBe("result-mismatch");
    expect(saved.diagnostic).toContain(`Wasm ${String(value)}, Node ${String(value)}`);
  });

  it("catches a driver that only computes index zero of a multi-call batch", async () => {
    let ticks = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => ++ticks);
    try {
      const result = await measureStandalonePerf(
        "op",
        () => 1,
        (n: number) => n,
        { ...timing, targetMs: 12, warmupRounds: 0 },
      );
      expect(result).toMatchObject({
        status: "result-mismatch",
        phase: "measure",
        pair: 1,
        iters: 12,
        expectedChecksum: 12,
        actualChecksum: 1,
      });
    } finally {
      clock.mockRestore();
    }
  });

  it("reports the sign of a different zero", async () => {
    const result = await measureStandalonePerf(
      "op",
      () => -0,
      () => 0,
      timing,
    );
    expect(result.diagnostic).toContain("Wasm -0, Node 0");
  });

  it("uses the timed returns without extra calls or a constant-result assumption", async () => {
    let wasm = 0,
      node = 0;
    const result = await measureStandalonePerf(
      "op",
      () => ++wasm,
      () => ++node,
      timing,
    );
    expect([wasm, node]).toEqual([6, 6]);
    expect(result.status).toBe("measured");
    expect(result.ratioSamples).toHaveLength(3);
  });
});
