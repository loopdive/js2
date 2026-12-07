// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #7917 — GitHub restricts `pull_request_target` on public repositories by default, and since 2026-12-02 every run on
 * it failed at startup, so the required `cla-check` never posted. The three workflows that used it run on
 * `pull_request`. They must keep the old trigger types and must never execute PR code: every checkout names a base
 * ref (the pull_request default is the PR merge ref), and every job carries the same-repository guard, because a fork
 * PR gets no secrets and a read-only token on `pull_request`.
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

const MOVED: Record<string, string> = {
  "cla-check.yml": "[opened, synchronize, reopened, edited]",
  // synchronize is new: the push that resolves a merge conflict re-enforces a hold the conflict hid.
  "auto-arm-merge.yml": "[opened, reopened, ready_for_review, converted_to_draft, labeled, unlabeled, synchronize]",
  "passive-stack-retarget.yml": "[closed, synchronize]",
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

  describe.each(Object.entries(MOVED))("%s", (file, types) => {
    const text = read(file);

    it("triggers on pull_request with its former types", () => {
      expect(yamlOnly(text)).toContain(`on:\n  pull_request:\n    types: ${types}\n`);
    });

    it("checks out only a base ref, never the PR merge ref", () => {
      const steps = text.split("uses: actions/checkout@").slice(1);
      expect(steps.length).toBeGreaterThan(0);
      for (const step of steps) expect(step.split(/\n {6}- /)[0]).toMatch(BASE_REF);
    });

    it("skips every job for a fork PR, which has no secrets on pull_request", () => {
      const all = jobs(text);
      expect(all).toHaveLength(file === "passive-stack-retarget.yml" ? 2 : 1);
      for (const job of all) expect(job.split("steps:")[0]).toContain(SAME_REPOSITORY);
    });
  });
});
