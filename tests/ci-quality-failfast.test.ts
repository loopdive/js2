// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The required quality gate and the expensive Test262 matrix start in parallel
 * for merge groups. Once quality fails, Test262 cannot rescue that group, so CI
 * cancels only the exact sibling run instead of spending the rest of its shard
 * wave. These workflow-contract assertions keep the cancellation fail-safe.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { workflowStep, workflowStepScript } from "./helpers/workflow-step.js";

const ROOT = resolve(import.meta.dirname ?? ".", "..");
const workflow = readFileSync(resolve(ROOT, ".github/workflows/ci.yml"), "utf8");
const jobStart = workflow.indexOf("  cancel-test262-on-quality-failure:");
const jobEnd = workflow.indexOf("\n  linear-tests:", jobStart);
const job = workflow.slice(jobStart, jobEnd);

describe("quality history fetch", () => {
  const script = workflowStepScript(workflowStep(workflow, "Fetch main history without blobs"));
  const main = "fetch --no-tags --filter=blob:none --depth=200 origin +refs/heads/main:refs/remotes/origin/main";
  const head = "fetch --no-tags --filter=blob:none --deepen=200 origin abc123";

  function run(failAt: string, message: string, persistent = false) {
    const mock = `
      exec 3>&1
      retried=no
      sleep() { retried=yes; }
      git() {
        echo "$*" >&3
        [ "$*" = "$FAIL_AT" ] || return 0
        if [ "$retried" = yes ] && [ "$PERSIST" = false ]; then return 0; fi
        echo "$MESSAGE" >&2
        return 128
      }
    `;
    const result = spawnSync("bash", ["-e", "-c", mock + script], {
      encoding: "utf8",
      env: { GITHUB_SHA: "abc123", FAIL_AT: failAt, MESSAGE: message, PERSIST: String(persistent) },
    });
    return { status: result.status, calls: result.stdout.split("\n").filter((line) => line.startsWith("fetch ")) };
  }

  it("retries only the interrupted transfer with the same depth and ref", () => {
    expect(run(main, "fatal: protocol error: bad pack header")).toEqual({ status: 0, calls: [main, main, head] });
    expect(run(head, "fatal: early EOF")).toEqual({ status: 0, calls: [main, head, head] });
  });

  it("stops on a missing ref or another broken pack", () => {
    expect(run(main, "fatal: couldn't find remote ref main")).toEqual({ status: 128, calls: [main] });
    expect(run(main, "fatal: bad pack header", true)).toEqual({ status: 128, calls: [main, main] });
    expect(run(head, "fatal: early EOF", true)).toEqual({ status: 128, calls: [main, head, head] });
  });
});

describe("quality-failure Test262 cancellation", () => {
  it("runs only after merge-group quality has actually failed", () => {
    expect(jobStart).toBeGreaterThanOrEqual(0);
    expect(jobEnd).toBeGreaterThan(jobStart);
    expect(job).toContain("needs: quality");
    expect(job).toContain(
      "if: ${{ always() && github.event_name == 'merge_group' && needs.quality.result == 'failure' }}",
    );
    expect(job).toContain("actions: write");
  });

  it("selects only the active Test262 sibling for the exact merge-group SHA", () => {
    expect(job).toContain("event=merge_group&head_sha=${HEAD_SHA}&per_page=100");
    expect(job).toContain('[ "$run_name" = "Test262 Sharded" ]');
    expect(job).toContain('[ "$run_path" = ".github/workflows/test262-sharded.yml" ]');
    expect(job).toContain('[ "$run_sha" = "$HEAD_SHA" ]');
    expect(job).toContain('[ "$run_event" = "merge_group" ]');
    expect(job).toContain("queued|in_progress");
    expect(job).toContain("actions/runs/${run_id}/cancel");
  });

  it("does one lookup without polling or retrying", () => {
    expect(job).toContain("One exact-SHA lookup, with no polling or retry loop");
    expect(job).not.toContain("sleep ");
    expect(job).not.toContain("for attempt in");
  });
});

it("cancels only dead or replaced queue commits, including after a snapshot race", () => {
  const sweeper = readFileSync(resolve(ROOT, ".github/workflows/merge-group-sweeper.yml"), "utf8");
  // (#9069) A sweep that waits for a runner keeps its place.
  expect(sweeper).toMatch(/^ {2}cancel-in-progress: false$/m);
  const script = sweeper.split("        run: |\n")[1]!.replace(/^ {10}/gm, "");
  const sha = "a".repeat(40);
  const next = "b".repeat(40);
  const mock = `
    gh() {
      if [[ "$*" == *"POST"* ]]; then echo "$*" >&2; return; fi
      [[ "$*" == *"status=queued"* ]] || return 0
      for n in 1 2 3 4 5 6; do
        printf '%s\\tgh-readonly-queue/main/pr-%s\\t%s\\tCI\\n' "$n" "$n" "${sha}"
      done
    }
    git() {
      case "$3" in
        *'/*') printf '%s\\trefs/heads/gh-readonly-queue/main/pr-1\\n' '${sha}' ;;
        *) case "$4" in
          *-2) return 2 ;;
          *-3) printf '%s\\t%s\\n' '${next}' "$4" ;;
          *-4) return 128 ;;
          *-5) printf '%s\\t%s\\n' '${sha}' "$4" ;;
          *-6) echo malformed ;;
          *) return 99 ;;
        esac ;;
      esac
    }
  `;
  const result = spawnSync("bash", ["-c", mock + script], {
    encoding: "utf8",
    env: { GITHUB_REPOSITORY: "example/repo", PATH: "/usr/bin:/bin" },
  });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr.trim().split("\n")).toEqual(
    [2, 3].map((id) => "api -X POST repos/example/repo/actions/runs/" + id + "/cancel"),
  );
});
