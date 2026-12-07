// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #7917 — GitHub restricts `pull_request_target` on public repositories by default, and since 2026-12-02 every run on
 * it failed at startup, so the required `cla-check` never posted. The three workflows that used it run on
 * `pull_request`. They keep their old trigger types and never execute PR head code: every checkout names a base ref
 * (the pull_request default is the PR merge ref).
 *
 * Fork PRs (a third of the open queue comes from the team fork) get a read-only token and no secrets on
 * `pull_request`. `cla-check` must still run for them, read-only, because a skipped required check counts as passing;
 * the two secret-using workflows skip them instead.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const WORKFLOWS = join(import.meta.dirname, "..", ".github", "workflows");
const read = (file: string) => readFileSync(join(WORKFLOWS, file), "utf8");
/** The workflow text without comment lines, so only YAML that GitHub reads is checked. */
const yamlOnly = (text: string) =>
  text
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");

interface Moved {
  readonly types: string;
  readonly jobs: number;
  /** A fork PR's run: verified read-only, or skipped by the same-repository guard. */
  readonly forks: "verify" | "skip";
}
const MOVED: Record<string, Moved> = {
  "cla-check.yml": { types: "[opened, synchronize, reopened, edited]", jobs: 1, forks: "verify" },
  // synchronize is new: the push that resolves a merge conflict re-enforces a hold the conflict hid.
  "auto-arm-merge.yml": {
    types: "[opened, reopened, ready_for_review, converted_to_draft, labeled, unlabeled, synchronize]",
    jobs: 1,
    forks: "skip",
  },
  "passive-stack-retarget.yml": { types: "[closed, synchronize]", jobs: 2, forks: "skip" },
};
const BASE_REF = /ref: \$\{\{ github\.event\.(pull_request\.base\.sha|repository\.default_branch) \}\}/;
const SAME_REPOSITORY = "github.event.pull_request.head.repo.full_name == github.repository";

/** Each job's text, from its key to the next job's key. */
function jobs(text: string): string[] {
  const yaml = yamlOnly(text);
  return yaml
    .slice(yaml.indexOf("\njobs:\n"))
    .split(/\n {2}(?=[a-z][\w-]*:\n)/)
    .slice(1);
}

describe("#7917 no workflow depends on pull_request_target", () => {
  it.each(readdirSync(WORKFLOWS).filter((file) => /\.ya?ml$/.test(file)))("%s does not trigger on it", (file) => {
    expect(yamlOnly(read(file))).not.toMatch(/\bpull_request_target\s*:/);
  });

  describe.each(Object.entries(MOVED))("%s", (file, moved) => {
    const text = read(file);

    it("triggers on pull_request with its former types", () => {
      expect(yamlOnly(text)).toContain(`on:\n  pull_request:\n    types: ${moved.types}\n`);
    });

    it("checks out only a base ref, never the PR merge ref", () => {
      const steps = text.split("uses: actions/checkout@").slice(1);
      expect(steps.length).toBeGreaterThan(0);
      for (const step of steps) expect(step.split(/\n {6}- /)[0]).toMatch(BASE_REF);
    });

    it(`${moved.forks === "skip" ? "skips" : "runs"} every job for a fork PR`, () => {
      const all = jobs(text);
      expect(all).toHaveLength(moved.jobs);
      for (const job of all) {
        const condition = job.split("steps:")[0]!;
        if (moved.forks === "skip") expect(condition).toContain(SAME_REPOSITORY);
        else expect(condition).not.toMatch(/head\.repo\.full_name/);
      }
    });
  });

  it("cla-check verifies a fork PR read-only and reports through its own `cla-check` check run", () => {
    const yaml = yamlOnly(read("cla-check.yml"));
    // The job id is the check run's name, and the required context is `cla-check`.
    expect(yaml).toMatch(/\njobs:\n {2}cla-check:\n/);
    expect(yaml).toContain('const readOnly = context.eventName === "pull_request" &&');
    expect(yaml).toContain("head.repo.full_name !== `${org}/${repo}`");
    // No write on the read-only path: no commit status, no signature commit, no comment.
    expect(yaml).toMatch(/async function setStatus\(state, description\) \{\n\s+if \(readOnly\) return;/);
    expect(yaml).toContain('context.eventName === "pull_request" && !readOnly &&');
    expect(yaml).toMatch(/if \(readOnly\) \{\n\s+core\.setFailed\(/);
    // Recording stays on issue_comment, which re-runs the fork's failed verify run.
    expect(yaml).toContain("actions: write");
    expect(yaml).toContain("github.rest.actions.reRunWorkflow");
  });
});
