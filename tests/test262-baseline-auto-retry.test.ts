import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..");
const WORKFLOW = readFileSync(resolve(ROOT, ".github/workflows/retry-test262-baseline.yml"), "utf8");

describe("Test262 daily run retries", () => {
  it("retries the daily run on main, twice at most", () => {
    expect(WORKFLOW).toContain('workflows: ["Test262 Sharded"]');
    expect(WORKFLOW).toContain("actions: write");
    expect(WORKFLOW).toContain("github.event.workflow_run.head_branch == 'main'");
    expect(WORKFLOW).toContain("github.event.workflow_run.run_attempt < 3");
    expect(WORKFLOW).toContain("github.event.workflow_run.event == 'schedule'");
  });

  it("retries the shards of the measurement and nothing else (#7551)", () => {
    const bash = /\[\[ ! "\$job_name" =~ (.+?) \]\]/.exec(WORKFLOW)?.[1];
    expect(bash, "shard-name pattern not found").toBeDefined();
    // Bash ERE with escaped spaces -> the same pattern as a JS RegExp.
    const shard = new RegExp(bash!.replace(/\\ /g, " "));
    expect(shard.test("test262 IR standalone measurement shard 102")).toBe(true);
    for (const name of [
      "merge shard reports",
      "merge complete IR standalone measurement",
      "check the full IR measurement",
      "test262 IR standalone measurement shard x",
    ])
      expect(shard.test(name), name).toBe(false);
  });

  it("reruns only failed shard cells and leaves semantic failures for diagnosis", () => {
    expect(WORKFLOW).toContain("Non-shard failure is not auto-retryable");
    expect(WORKFLOW).toContain("/rerun-failed-jobs");
  });
});
