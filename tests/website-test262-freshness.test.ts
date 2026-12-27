import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..");

function readRepo(path: string): string {
  return readFileSync(resolve(ROOT, path), "utf8");
}

describe("website Test262 pass-rate freshness", () => {
  it("builds report data from the canonical current snapshots before public mirrors", () => {
    const buildPages = readRepo("scripts/build-pages.js");

    const hostCurrent = buildPages.indexOf('join(BENCHMARKS_RESULTS_DIR, "test262-current.json")');
    const hostPublic = buildPages.indexOf('join(PUBLIC_BENCH, "test262-report.json")');
    const standaloneCurrent = buildPages.indexOf('join(BENCHMARKS_RESULTS_DIR, "test262-standalone-current.json")');
    const standalonePublic = buildPages.indexOf('join(PUBLIC_BENCH, "test262-standalone-report.json")');

    expect(hostCurrent).toBeGreaterThanOrEqual(0);
    expect(hostPublic).toBeGreaterThan(hostCurrent);
    expect(standaloneCurrent).toBeGreaterThanOrEqual(0);
    expect(standalonePublic).toBeGreaterThan(standaloneCurrent);
  });

  it("keeps the checked-in Vite report mirrors on the same baseline as current", () => {
    const currentHost = JSON.parse(readRepo("benchmarks/results/test262-current.json"));
    const servedHost = JSON.parse(readRepo("website/public/benchmarks/results/test262-report.json"));
    const currentStandalone = JSON.parse(readRepo("benchmarks/results/test262-standalone-current.json"));
    const servedStandalone = JSON.parse(readRepo("website/public/benchmarks/results/test262-standalone-report.json"));

    expect(servedHost.baseline_sha).toBe(currentHost.baseline_sha);
    expect(servedHost.summary).toEqual(currentHost.summary);
    expect(servedStandalone.baseline_sha).toBe(currentStandalone.baseline_sha);
    expect(servedStandalone.summary).toEqual(currentStandalone.summary);
  });

  it("mirrors the reports before a deploy", () => {
    const syncScript = readRepo("scripts/sync-test262-report-mirrors.mjs");
    expect(syncScript).toContain('"benchmarks/results/test262-current.json"');
    expect(syncScript).toContain('"benchmarks/results/test262-standalone-current.json"');
    expect(readRepo(".github/workflows/deploy-pages.yml")).toContain("node scripts/sync-test262-report-mirrors.mjs");
  });
});
