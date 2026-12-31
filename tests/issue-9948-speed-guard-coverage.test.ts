// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9948) A missing measurement must not read like an unchanged program.
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { compare, readTimes } from "../benchmarks/speed-guard/compare.mjs";
import { missingSources, selectPrograms } from "../benchmarks/speed-guard/programs.mjs";
import { judge, report } from "../benchmarks/speed-guard/verdict.mjs";

const none = new Set<string>();
const both = selectPrograms("richards,splay");
// Existing files with different bytes. The timing function records order without executing them.
const base = { wasm: join(import.meta.dirname, "../benchmarks/speed-guard/verdict.mjs") };
const head = { wasm: join(import.meta.dirname, "../benchmarks/speed-guard/time.mjs") };

describe("speed guard coverage", () => {
  it.each(["", ",", "richards,", "unknown", "splay,unknown"])("rejects --only %j", (only) => {
    expect(() => selectPrograms(only)).toThrow(/--only/);
  });

  it("only loses Octane programs that need the unverified sources", () => {
    const programs = selectPrograms("acorn-linear,richards,splay");
    const partial = { cached: ["base.js"], fetched: ["richards.js"] };
    expect([...missingSources(programs, partial)]).toEqual([["splay", "splay.js"]]);
    expect([...missingSources(programs, { ...partial, cached: [] }).keys()]).toEqual(["richards", "splay"]);
  });

  it("does not claim a comparison when all inputs are missing, even with allowances", async () => {
    const error = { error: "base compiler failed" };
    const missing = await compare("richards", error, error, vi.fn());
    const result = report([missing], new Set(["richards"]), both);
    expect(result.exitCode).toBe(2);
    expect(result.unavailable).toEqual(["richards", "splay"]);
    expect(result.failed).toEqual([]);
    expect(result.text).toContain("splay |  |  | no result | unavailable");
    expect(result.text).toContain("Expected 2, timed 0, identical 0, unavailable 2");
    expect(report([], none).exitCode).toBe(2);
  });

  it("accepts identical bytes without timing and warns on partial coverage", async () => {
    const clock = vi.fn();
    const equal = await compare("richards", base, base, clock);
    expect(clock).not.toHaveBeenCalled();
    const complete = report([equal], none);
    expect(complete.exitCode).toBe(0);
    expect(complete.text).toContain("Expected 1, timed 0, identical 1, unavailable 0");
    const partial = report([equal], none, both);
    expect(partial.exitCode).toBe(0);
    expect(partial.unavailable).toEqual(["splay"]);
    expect(partial.text).toContain("Incomplete comparison");
  });

  it("retries non-numeric and incomplete samples exactly once, including a one-build diagnostic", async () => {
    const clock = vi.fn().mockResolvedValueOnce("bad JSON").mockResolvedValue("[2,3]");
    expect(await readTimes(clock, 2)).toEqual([2, 3]);
    expect(clock).toHaveBeenCalledTimes(2);
    const wrongWidth = vi.fn().mockResolvedValue("[2,3]");
    await expect(readTimes(wrongWidth, 1)).rejects.toThrow("invalid measurements");
    expect(wrongWidth).toHaveBeenCalledTimes(2);
  });

  it("cannot pass a malformed pair or a short run", async () => {
    for (const pair of [[0, 1], [1, -2], [NaN, 1], [1, Infinity], [1, null], [1, "2"], [1], [1, 2, 3]]) {
      expect(judge({ name: "splay", rounds: [[1, 1], pair] }, none)).toBe("unavailable");
    }
    expect(judge({ name: "splay", rounds: [[1, 1]] }, none)).toBe("unavailable");
    const bad = await compare("splay", base, head, () => readTimes(async () => "[1,null]", 2));
    expect(report([bad], none).exitCode).toBe(2);
  });

  it("keeps a measured loss even with a missing peer and records an explicit allowance separately", async () => {
    const time = vi.fn(async (first: string) => (first === base.wasm ? [1, 2] : [2, 1]));
    const slow = await compare("richards", base, head, time);
    expect(time).toHaveBeenNthCalledWith(1, base.wasm, head.wasm);
    expect(time).toHaveBeenNthCalledWith(2, head.wasm, base.wasm);
    const result = report([slow], none, both);
    expect(result.exitCode).toBe(1);
    expect(result.failed).toEqual(["richards"]);
    expect(result.text).toContain("timed 1, identical 0, unavailable 1, regressed 1, broken 0, allowed 0");
    const accepted = report([slow], new Set(["richards"]));
    expect(accepted.exitCode).toBe(0);
    expect(accepted.text).toContain("regressed 1, broken 0, allowed 1");
  });

  it("keeps a failed pair unavailable when both builds run separately", async () => {
    const time = vi.fn().mockRejectedValueOnce(new Error("paired timeout")).mockResolvedValue([1]);
    const row = await compare("splay", base, head, time);
    expect(time.mock.calls).toEqual([[base.wasm, head.wasm], [base.wasm], [head.wasm]]);
    expect(row).toEqual({ name: "splay", unavailable: "paired run failed: paired timeout" });
    expect(report([row], none).exitCode).toBe(2);
  });

  it("keeps malformed head timings unavailable after a failed pair", async () => {
    const time = (...builds: string[]) =>
      readTimes(async () => {
        if (builds.length === 2) throw new Error("paired timeout");
        return builds[0] === base.wasm ? "[1]" : "[null]";
      }, builds.length);
    const row = await compare("splay", base, head, time);
    expect(row).toEqual({ name: "splay", unavailable: "head run failed: invalid measurements from timer" });
    expect(report([row], none).exitCode).toBe(2);
  });

  it("blames a runtime failure only when the base runs and the head fails alone", async () => {
    const failing = vi.fn().mockRejectedValue(new Error("execution failed"));
    const missing = await compare("splay", base, head, failing);
    expect(failing).toHaveBeenLastCalledWith(base.wasm);
    expect(report([missing], none).exitCode).toBe(2);
    const workingBase = vi
      .fn()
      .mockRejectedValueOnce(new Error("execution failed"))
      .mockResolvedValueOnce([1])
      .mockRejectedValueOnce(new Error("head trapped"));
    const broken = await compare("splay", base, head, workingBase);
    expect(broken).toEqual({ name: "splay", broken: "head trapped" });
    const result = report([broken], none);
    expect(result.exitCode).toBe(1);
    expect(result.failed).toEqual(["splay"]);
    expect(result.text).toContain("broken 1");
  });
});
