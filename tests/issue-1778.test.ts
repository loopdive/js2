import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname ?? ".", "..");

function readRepo(path: string): string {
  return readFileSync(join(ROOT, path), "utf-8");
}

describe("#1778 landing standalone test262 pass rate", () => {
  it("publishes the measured standalone summary", () => {
    const websiteReport = readRepo("website/public/benchmarks/results/test262-standalone-report.json");
    const publicReport = readRepo("public/benchmarks/results/test262-standalone-report.json");
    const report = JSON.parse(websiteReport);

    // This pinned the hand-published 2026-06-01 summary-only snapshot (4,368 /
    // 43,106). The report is now the full standalone report that
    // `test262-sharded.yml` promote-baseline rewrites on every merge to main,
    // so exact counts are a moving target by design. Pin what the host-off
    // toggle relies on: both deployed twins agree, the report is the
    // standalone lane's, and its headline summary is a coherent measurement.
    expect(JSON.parse(publicReport)).toEqual(report);
    expect(report.mode.target).toBe("standalone");
    const { pass, total } = report.summary;
    expect(Number.isInteger(pass) && Number.isInteger(total)).toBe(true);
    expect(total).toBeGreaterThan(0);
    expect(pass).toBeGreaterThan(0);
    expect(pass).toBeLessThanOrEqual(total);
  });

  it("pages build copies the standalone report into the deployed benchmark results", () => {
    const buildPages = readRepo("scripts/build-pages.js");

    expect(buildPages).toContain("test262StandaloneReportSource");
    expect(buildPages).toContain("test262-standalone-report.json");
  });
});
