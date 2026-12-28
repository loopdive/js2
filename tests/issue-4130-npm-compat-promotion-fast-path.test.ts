// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  changedFilesFromGit,
  classifyNpmCompatChange,
  isNpmCompatPromotionOnly,
  NPM_COMPAT_PROMOTION_ARTIFACTS,
  validateNpmCompatPromotion,
} from "../scripts/check-npm-compat-promotion.mjs";

const ROOT = resolve(fileURLToPath(new URL("../", import.meta.url)));
const ci = readFileSync(resolve(ROOT, ".github/workflows/ci.yml"), "utf8");
const benchmarks = readFileSync(resolve(ROOT, ".github/workflows/benchmark-refresh.yml"), "utf8");
const autoEnqueue = readFileSync(resolve(ROOT, ".github/workflows/auto-enqueue.yml"), "utf8");

function copyArtifacts() {
  const root = mkdtempSync(join(tmpdir(), "npm-compat-promotion-"));
  for (const path of NPM_COMPAT_PROMOTION_ARTIFACTS) {
    cpSync(resolve(ROOT, path), resolve(root, path), { recursive: true });
  }
  return root;
}

describe("npm-compat promotion artifact validation", () => {
  const report = (path: string) => path.endsWith("npm-compat.json");

  it("recognizes only a complete generated diff", () => {
    expect(isNpmCompatPromotionOnly(NPM_COMPAT_PROMOTION_ARTIFACTS)).toBe(true);
    expect(isNpmCompatPromotionOnly([...NPM_COMPAT_PROMOTION_ARTIFACTS, "src/index.ts"])).toBe(false);
    for (const missing of NPM_COMPAT_PROMOTION_ARTIFACTS.filter(report)) {
      expect(classifyNpmCompatChange(NPM_COMPAT_PROMOTION_ARTIFACTS.filter((path) => path !== missing))).toEqual({
        touchesArtifacts: true,
        complete: false,
        promotionOnly: false,
      });
    }
    expect(classifyNpmCompatChange([...NPM_COMPAT_PROMOTION_ARTIFACTS, "src/index.ts"])).toEqual({
      touchesArtifacts: true,
      complete: true,
      promotionOnly: false,
    });
  });

  it("a refresh may change the report alone (#8913, #9739)", () => {
    expect(isNpmCompatPromotionOnly(NPM_COMPAT_PROMOTION_ARTIFACTS.filter(report))).toBe(true);
    expect(classifyNpmCompatChange(NPM_COMPAT_PROMOTION_ARTIFACTS.filter((path) => !report(path))).complete).toBe(
      false,
    );
  });

  it("accepts the committed report, mirrors, timings, and provenance", () => {
    expect(validateNpmCompatPromotion(ROOT)).toMatchObject({
      packageCount: expect.any(Number),
      perfCount: expect.any(Number),
      sourceRevision: expect.stringMatching(/^[0-9a-f]{40}$/),
    });
  });

  it("rejects a public artifact that differs from its canonical twin", () => {
    const root = copyArtifacts();
    const publicReport = resolve(root, "website/public/benchmarks/results/npm-compat.json");
    writeFileSync(publicReport, `${readFileSync(publicReport, "utf8")}\n`);
    expect(() => validateNpmCompatPromotion(root)).toThrow(/not byte-identical/);
  });

  /** The committed artifacts with a report of `generatedAt`, in which the package `measured` was measured then. */
  function laterReport(generatedAt: string, measured?: string, timed = true) {
    const root = copyArtifacts();
    for (const path of NPM_COMPAT_PROMOTION_ARTIFACTS.filter(report)) {
      const fullPath = resolve(root, path);
      const contents = JSON.parse(readFileSync(fullPath, "utf8"));
      contents.generatedAt = generatedAt;
      if (measured) {
        const row = contents.packages.find(({ name }: { name: string }) => name === measured);
        row.measuredAt = generatedAt;
        if (!timed) row.perf = null;
      }
      writeFileSync(fullPath, `${JSON.stringify(contents, null, 2)}\n`);
    }
    return root;
  }
  const LATER = "2099-01-01T00:00:00.000Z";

  it("rejects report/history provenance drift", () => {
    expect(() => validateNpmCompatPromotion(laterReport(LATER, "uuid"))).toThrow(/no run for the speed of uuid/);
    expect(() => validateNpmCompatPromotion(laterReport("2020-01-01T00:00:00.000Z"))).toThrow(/older than the newest/);
  });

  it("accepts a refresh that measured no speed, which adds no history run (#9739)", () => {
    expect(validateNpmCompatPromotion(laterReport(LATER, "uuid", false))).toMatchObject({ generatedAt: LATER });
  });
});

// A passing merge group also lands the entries beneath it, so an artifact refresh on top of a source change must not
// take the fast path: on 2026-12-23 one carried a red PR onto main (#6763).
describe("#6763 — a stacked merge group is classified by the whole stack", () => {
  // In a git hook these name the real repository, for the classifier's own git calls too.
  beforeAll(() => {
    for (const name of Object.keys(process.env)) if (name.startsWith("GIT_")) vi.stubEnv(name, undefined);
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });

  /** Commits `files` on top of the last commit. */
  function commit(root: string, files: readonly string[]) {
    for (const file of files) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), "changed");
    }
    git(root, "add", "-A");
    git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "entry");
  }

  function git(root: string, ...args: string[]) {
    execFileSync("git", args, { cwd: root });
  }

  /** What the classifier says about a queue of `entries`, each one commit on main. */
  function promotionOnly(entries: (readonly string[])[], queueBaseRef: string): boolean {
    const root = mkdtempSync(join(tmpdir(), "npm-compat-queue-"));
    git(root, "init", "-q", "-b", "main");
    git(root, "remote", "add", "origin", root);
    commit(root, ["README.md"]);
    git(root, "checkout", "-q", "-b", "queue");
    for (const files of entries) commit(root, files);
    return isNpmCompatPromotionOnly(changedFilesFromGit({ base: "HEAD^", queueBaseRef }, root));
  }

  const main = "refs/heads/main";

  it("a refresh on top of a source change runs the full gates", () => {
    expect(promotionOnly([["src/index.ts"], NPM_COMPAT_PROMOTION_ARTIFACTS], main)).toBe(false);
  });

  it("a refresh built directly on main keeps the fast path", () => {
    expect(promotionOnly([NPM_COMPAT_PROMOTION_ARTIFACTS], main)).toBe(true);
  });

  it("outside the queue the first parent stays the base", () => {
    expect(promotionOnly([["src/index.ts"], NPM_COMPAT_PROMOTION_ARTIFACTS], "")).toBe(true);
  });

  it("a branch tip that cannot be fetched is an error, which main() turns into the full gates", () => {
    expect(() => promotionOnly([NPM_COMPAT_PROMOTION_ARTIFACTS], "refs/heads/missing")).toThrow();
  });

  it("every classifier step of the workflow names the queue's base branch", () => {
    const steps = ci.split(/\n(?= {6}- )/).filter((block) => block.includes("check-npm-compat-promotion.mjs"));
    expect(steps).toHaveLength(2);
    for (const step of steps) {
      expect(step).toContain("QUEUE_BASE_REF: ${{ github.event.merge_group.base_ref }}");
      expect(step).toContain('--queue-base-ref "$QUEUE_BASE_REF"');
    }
  });
});

describe("npm-compat promotion CI fast path", () => {
  it("classifies the exact artifact diff before selecting heavy suites", () => {
    const changes = ci.slice(ci.indexOf("  changes:"), ci.indexOf("  quality-lane:"));
    expect(changes).toContain("scripts/check-npm-compat-promotion.mjs");
    expect(changes).toContain("steps.npm_compat.outputs.only");
    expect(changes).toMatch(/npm-compat artifact-only diff[\s\S]*?code=false/);
  });

  it("keeps every post-classification quality step off the artifact-only path", () => {
    // (#7563) The gates live in the `quality-lane` matrix; `quality` only aggregates.
    const quality = ci.slice(ci.indexOf("  quality-lane:"), ci.indexOf("\n  quality:"));
    const stepBlocks = quality
      .slice(quality.indexOf("    steps:"))
      .split(/\n(?= {6}- (?:name:|uses:|run:))/)
      .slice(1);

    for (const block of stepBlocks) {
      const isCheckout = block.includes("actions/checkout@v5");
      const isClassifier = block.includes("id: npm_compat");
      if (isCheckout || isClassifier) continue;
      expect(block, block.split("\n")[0]).toContain("steps.npm_compat.outputs.only != 'true'");
    }
  });

  it("measures benchmarks only after merge and ignores the npm-compat artifact push", () => {
    const trigger = benchmarks.slice(benchmarks.indexOf("on:"), benchmarks.indexOf("permissions:"));
    expect(trigger).not.toContain("pull_request:");
    expect(trigger).toMatch(/push:\s*\n\s*branches: \[main\]/);
    expect(trigger.match(/paths-ignore:/g)).toHaveLength(1);
    for (const path of NPM_COMPAT_PROMOTION_ARTIFACTS) {
      const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      expect(trigger.match(new RegExp(`^\\s+- "${escaped}"$`, "gm"))).toHaveLength(1);
    }
  });

  it("does not wait for post-merge benchmarks before enqueueing PRs", () => {
    const workflowRun = autoEnqueue.slice(autoEnqueue.indexOf("workflow_run:"), autoEnqueue.indexOf("schedule:"));
    expect(workflowRun).not.toContain("Refresh Benchmarks");
    expect(workflowRun).toContain('workflows: ["Test262 Sharded", "CI"]');
  });
});
