// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #7907 — the serial re-run timeout was 180 s, but issue-7350-b3e-number-radix runs 788 s alone on Node 25, so a batch
 * timeout that caught it in flight scored a healthy file red "timeout". The default is now 1200 s. The progress reporter
 * records each file's wall time, and the gate warns about every file over half the timeout.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { warnSlowFiles } from "../scripts/known-failures-gate.mjs";
import KnownFailuresReporter from "../scripts/lib/known-failures-reporter.mjs";

const timed = (seconds: number) => ({ entry: { startTime: 0, endTime: seconds * 1000 } });

describe("#7907 the serial re-run timeout covers the slowest file, and slow files are named", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("the reporter gives each ended file the wall time since a worker picked it up", () => {
    const rows: any[] = [];
    const reporter = new KnownFailuresReporter();
    reporter.write = (row: any) => rows.push(row);
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    reporter.onTestModuleQueued({ moduleId: "/r/a.test.ts" });
    now.mockReturnValue(5_000);
    reporter.onTestModuleStart({ moduleId: "/r/a.test.ts" });
    now.mockReturnValue(9_000);
    reporter.onTestModuleEnd({
      moduleId: "/r/a.test.ts",
      task: { filepath: "/r/a.test.ts", result: { state: "pass" } },
    });
    const end = rows.find((row) => row.event === "end");
    expect([end.entry.startTime, end.entry.endTime]).toEqual([1_000, 9_000]);
  });

  it("warns about a file over half the 1200 s default, and only about it", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    warnSlowFiles(
      new Map<string, unknown>([
        ["tests/slow.test.ts", timed(788)],
        ["tests/fine.test.ts", timed(590)],
        ["tests/crashed.test.ts", { crash: "worker died" }],
      ]),
      "root",
    );
    expect(log.mock.calls.map(([line]) => line)).toEqual([
      "::warning title=Slow test file::root: tests/slow.test.ts took 788 s, over half the 1200 s serial re-run timeout.",
    ]);
  });

  it("follows KNOWN_FAILURES_SERIAL_FILE_TIMEOUT_SEC", () => {
    vi.stubEnv("KNOWN_FAILURES_SERIAL_FILE_TIMEOUT_SEC", "1000");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    warnSlowFiles(new Map([["tests/fine.test.ts", timed(590)]]), "root");
    expect(log).toHaveBeenCalledTimes(1);
  });
});
