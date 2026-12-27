import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { NPM_COMPAT_UPSTREAM_SOURCES } from "./npm-compat-upstream-sources.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

describe("npm-compat upstream GitHub source pins", () => {
  it("covers every package rendered on npm-compat exactly once", () => {
    const report = JSON.parse(readFileSync(join(HERE, "../../benchmarks/results/npm-compat.json"), "utf-8"));
    const rendered = report.packages ?? report.results ?? report;
    const expected = rendered
      .map((entry: { name: string; version: string }) => `${entry.name}@${entry.version}`)
      .sort();
    const actual = NPM_COMPAT_UPSTREAM_SOURCES.map((entry) => `${entry.name}@${entry.version}`).sort();
    expect(actual).toEqual(expected);
  });

  it("uses immutable commits and valid executable adapters", () => {
    const packageJson = JSON.parse(readFileSync(join(HERE, "../../package.json"), "utf-8"));
    for (const pin of NPM_COMPAT_UPSTREAM_SOURCES) {
      expect(pin.repo).toMatch(/^https:\/\/github\.com\/.+\.git$/);
      expect(pin.tag.length).toBeGreaterThan(0);
      expect(pin.commit).toMatch(/^[0-9a-f]{40}$/);
      expect(packageJson.scripts[pin.compileScript]).toBeTypeOf("string");
      if (pin.inventory) {
        expect(pin.inventory.fileCount).toBeGreaterThan(0);
        expect(pin.inventory.pathSha256).toMatch(/^[0-9a-f]{64}$/);
      }
      expect(pin.suiteScript).toBeTypeOf("string");
      expect(packageJson.scripts[pin.suiteScript]).toBeTypeOf("string");
    }
  });

  it("keeps source checkout caches out of git", () => {
    const gitignore = readFileSync(join(HERE, "../../.gitignore"), "utf-8");
    expect(gitignore).toContain("tests/dogfood/.npm-upstream-suites/");
    expect(existsSync(join(HERE, "npm-compat-upstream-sources.json"))).toBe(true);
  });

  it("runs the artifact checker through the refresh coordinator", () => {
    const workflows = join(HERE, "../../.github/workflows");
    expect(readFileSync(join(workflows, "npm-compat-refresh.yml"), "utf8")).toMatch(
      /^\s*uses:\s+\.\/\.github\/workflows\/npm-compat-promote\.yml\s*$/m,
    );
    expect(readFileSync(join(workflows, "npm-compat-promote.yml"), "utf8")).toMatch(
      /^\s*run:\s+node scripts\/check-npm-compat-artifact\.mjs\s*$/m,
    );
  });

  const measured = { kind: "upstream-suite", status: "measured", passed: 0, total: 2024, executed: 0 };
  it.each([
    {
      scenario: "refuses missing results",
      tests: undefined,
      error: "fixture has fixture-suite but its unit-test result is absent",
    },
    {
      scenario: "refuses a pending adapter",
      tests: { ...measured, status: "not-integrated" },
      error: "fixture still reports adapter pending despite fixture-suite",
    },
    { scenario: "accepts a measured group with no executed callbacks", tests: measured, error: null },
  ])("$scenario", ({ tests, error }) => {
    const dir = mkdtempSync(join(tmpdir(), "npm-compat-promotion-"));
    try {
      const report = join(dir, "report.json");
      const pins = join(dir, "pins.json");
      const checker = join(HERE, "../../scripts/check-npm-compat-artifact.mjs");
      const compile = { success: true };
      const others = Array.from({ length: 20 }, (_, i) => ({ name: "other-" + i, compile }));
      writeFileSync(report, JSON.stringify({ packages: [...others, { name: "fixture", compile, tests }] }));
      writeFileSync(pins, JSON.stringify([{ name: "fixture", suiteScript: "fixture-suite" }]));
      const child = spawnSync(process.execPath, [checker, report, pins], { cwd: dir, encoding: "utf8" });
      expect(child.error).toBeUndefined();
      expect(child.status).toBe(error ? 1 : 0);
      if (error) expect(child.stderr).toContain(error);
      else expect(child.stdout.trim()).toBe("ok: 21 packages");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("makes report generation reject configured suites missing from its executable registry", () => {
    const generator = readFileSync(join(HERE, "../../scripts/generate-npm-compat-report.mjs"), "utf-8");
    expect(generator).toContain("UPSTREAM_SUITE_RUNNERS");
    expect(generator).toContain("npm-compat upstream runner registry mismatch");
    expect(generator).toContain("runConfiguredUpstreamSuite(entry.name");
  });
});
