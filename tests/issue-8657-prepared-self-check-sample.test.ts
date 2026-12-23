// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8657 — One Test262 file in 400 compiles with every Prepared self-check on, chosen by its path.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PREPARED_SELF_CHECK_ONE_IN,
  PREPARED_SELF_CHECK_TIMEOUT_MS,
  preparedSelfCheckSummary,
  runsPreparedSelfChecks,
  runWithPreparedSelfCheckSample,
} from "../scripts/test262-prepared-self-checks.mjs";

const paths = Array.from({ length: 40_000 }, (_, index) => `test/language/generated/file-${index}.js`);
const sampled = paths.find(runsPreparedSelfChecks)!;
const other = paths.find((path) => !runsPreparedSelfChecks(path))!;
afterEach(() => vi.restoreAllMocks());

describe("#8657 — the Test262 sample with the Prepared self-checks on", () => {
  it("takes about one file in 400, the same ones every time", () => {
    const chosen = paths.filter(runsPreparedSelfChecks);
    expect(chosen.length).toBeGreaterThan((0.6 * paths.length) / PREPARED_SELF_CHECK_ONE_IN);
    expect(chosen.length).toBeLessThan((1.4 * paths.length) / PREPARED_SELF_CHECK_ONE_IN);
    expect(paths.filter(runsPreparedSelfChecks)).toEqual(chosen);
  });

  it("leaves every other file alone", async () => {
    const result = { status: "fail", error: "wrong value" };
    const run = vi.fn(async () => result);
    expect(await runWithPreparedSelfCheckSample(other, 30_000, run)).toBe(result);
    expect(run.mock.calls).toEqual([[false, 30_000]]);
    expect(result.error).toBe("wrong value");
  });

  it("names the checks in a sampled file's error and keeps the pool's own result object", async () => {
    const result = { status: "compile_error", error: "stale encoding" };
    const run = vi.fn(async () => result);
    expect(await runWithPreparedSelfCheckSample(sampled, 30_000, run)).toBe(result);
    expect(run.mock.calls).toEqual([[true, PREPARED_SELF_CHECK_TIMEOUT_MS]]);
    expect(result).toHaveProperty("preparedSelfChecks", true);
    expect(result.error).toMatch(/^stale encoding .*self-checks were on for this file/);
  });

  it("judges a sampled file that is too slow with the checks by a compile without them, and says so", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const run = vi.fn(async (checks: boolean) => ({ status: checks ? "compile_timeout" : "pass" }));
    expect(await runWithPreparedSelfCheckSample(sampled, 30_000, run)).toEqual({
      status: "pass",
      preparedSelfChecks: false,
    });
    expect(run.mock.calls).toEqual([
      [true, PREPARED_SELF_CHECK_TIMEOUT_MS],
      [false, 30_000],
    ]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(sampled));
  });

  it("counts in the summary which sampled files ran with the checks, and which did not", () => {
    const [first, second, third, skipped] = paths.filter(runsPreparedSelfChecks);
    const rows = [
      { file: first, status: "pass", prepared_self_checks: true },
      { file: second, status: "pass", prepared_self_checks: false },
      { file: third, status: "compile_error" },
      { file: skipped, status: "skip" },
      { file: other, status: "pass" },
    ];
    expect(preparedSelfCheckSummary(rows)).toContain(
      "1 of 3 sampled file(s) ran with them on; 1 got the verdict without them",
    );
  });
});
