// The standalone run history records `ir_only_pass`: the tests that pass with
// every unit compiled by the IR, no legacy fallback.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("append-run-history records ir_only_pass", () => {
  const append = (dir: string, summary: Record<string, number>) => {
    const report = join(dir, "report.json");
    writeFileSync(report, JSON.stringify({ summary }));
    execFileSync(process.execPath, [
      "scripts/append-run-history.mjs",
      "--runs-dir",
      dir,
      "--standalone-report",
      report,
      "--sha",
      "abc",
    ]);
    return JSON.parse(readFileSync(join(dir, "standalone-index.json"), "utf8"));
  };

  it("stores it, and appends a run whose only change is the IR-only count", () => {
    const dir = mkdtempSync(join(tmpdir(), "run-history-"));
    append(dir, { pass: 100, total: 200, ir_only_pass: 10 });
    const index = append(dir, { pass: 100, total: 200, ir_only_pass: 12 });
    expect(index.map((e: any) => e.ir_only_pass)).toEqual([10, 12]);
  });

  it("omits it when the report did not measure it", () => {
    const dir = mkdtempSync(join(tmpdir(), "run-history-"));
    expect(append(dir, { pass: 100, total: 200 })[0]).not.toHaveProperty("ir_only_pass");
  });
});
