// #9498 — the label `priority` keeps PRs that conflict with it out of the merge queue, and the label `queue-check`
// runs the queue's own checks on a PR before it is queued.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { conflictChecker, hasPriority, priorityFirst, priorityGate } from "../scripts/lib/queue-priority.mjs";
import { CHECKS, report, start } from "../scripts/queue-check.mjs";

const pr = (number: number, ...labels: string[]) => ({
  number,
  headRefName: `branch-${number}`,
  headRefOid: `head-${number}`,
  labels: labels.map((name) => ({ name })),
});

describe("#9498 the label priority", () => {
  const files: Record<number, string[]> = {
    1: ["src/a.ts", "src/b.ts", "plan/issues/1.md"],
    2: ["src/b.ts", "src/c.ts"],
    3: ["src/c.ts"],
    4: ["plan/issues/1.md"],
  };
  const gateOf = (
    prs: ReturnType<typeof pr>[],
    asked: number[] = [],
    conflicts = (_one: string, _other: string) => true,
  ) =>
    priorityGate(prs, {
      pathsOf(number: number) {
        asked.push(number);
        return files[number]!;
      },
      conflicts,
    });

  it("holds back only the PRs that change the same files", () => {
    const prs = [pr(1, "priority"), pr(2), pr(3), pr(4)];
    const gate = gateOf(prs);
    expect(prs.map(gate)).toEqual([null, "waits-for-priority:#1 (they conflict; shared: src/b.ts)", null, null]);
  });

  it("lets a PR pass that shares a file but does not conflict (#9579)", () => {
    const prs = [pr(1, "priority"), pr(3, "priority"), pr(2)];
    const pairs: string[] = [];
    const clean = (one: string, other: string) => pairs.push(`${one} ${other}`) < 0;
    expect(gateOf(prs, [], clean)(pr(2))).toBeNull();
    expect(pairs).toEqual(["head-2 head-1", "head-2 head-3"]);
    expect(gateOf(prs, [], (_one, other) => other === "head-3")(pr(2))).toMatch(/^waits-for-priority:#3 /);
  });

  it("counts a labelled PR on hold, and lets labelled PRs pass each other", () => {
    expect(gateOf([pr(1, "hold", "Priority"), pr(2)])(pr(2))).toMatch(/^waits-for-priority:#1 /);
    const prs = [pr(1, "priority"), pr(2, "priority")];
    expect(prs.map(gateOf(prs))).toEqual([null, null]);
  });

  it("reads no file list when no PR has the label, and each labelled PR's list once", () => {
    const asked: number[] = [];
    expect(gateOf([pr(2), pr(3)], asked)(pr(2))).toBeNull();
    expect(asked).toEqual([]);
    const gate = gateOf([pr(1, "priority"), pr(2), pr(3)], asked);
    gate(pr(2));
    gate(pr(3));
    expect(asked).toEqual([1, 2, 3]);
  });

  it("makes a PR wait when the files or the merge cannot be read", () => {
    const fails = () => {
      throw new Error("HTTP 502\nmore");
    };
    const prs = [pr(1, "priority"), pr(2)];
    expect(priorityGate(prs, { pathsOf: fails, conflicts: fails })(pr(2))).toBe("priority-unreadable: HTTP 502");
    expect(gateOf(prs, [], fails)(pr(2))).toBe("priority-unreadable: HTTP 502");
  });

  it("merges the two heads in a shallow checkout to find a conflict (#9579)", () => {
    const origin = mkdtempSync(join(tmpdir(), "priority-origin-"));
    const sweep = mkdtempSync(join(tmpdir(), "priority-sweep-"));
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
    const gitIn = (cwd: string) => (args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
        cwd,
        env,
        encoding: "utf8",
        stdio: "pipe",
      });
    try {
      const git = gitIn(origin);
      const lines = Array.from({ length: 9 }, (_, i) => `line ${i}`);
      const commit = (edit: Record<number, string>) => {
        writeFileSync(join(origin, "a.txt"), lines.map((line, i) => edit[i] ?? line).join("\n"));
        git(["add", "."]);
        git(["commit", "-q", "-m", "x"]);
        return git(["rev-parse", "HEAD"]).trim();
      };
      git(["init", "-q"]);
      for (const key of ["uploadpack.allowFilter", "uploadpack.allowAnySHA1InWant"]) git(["config", key, "true"]);
      const base = commit({});
      const [top, bottom, otherTop] = [{ 0: "top" }, { 8: "bottom" }, { 0: "other" }].map((edit) => {
        git(["checkout", "-q", "--detach", base]);
        return commit(edit);
      });
      gitIn(sweep)(["init", "-q"]);
      gitIn(sweep)(["remote", "add", "origin", `file://${origin}`]);
      const conflicts = conflictChecker({ gh: () => `${base}\n`, git: gitIn(sweep), repo: "o/r" });
      expect(conflicts(top!, bottom!)).toBe(false);
      expect(conflicts(top!, otherTop!)).toBe(true);
      expect(() => conflicts(top!, "f".repeat(40))).toThrow();
    } finally {
      for (const dir of [origin, sweep]) rmSync(dir, { recursive: true, force: true });
    }
  });

  it("puts labelled PRs first and keeps the order otherwise", () => {
    const order = priorityFirst([pr(5), pr(1, "priority"), pr(4), pr(2, "priority")]);
    expect(order.map((p: { number: number }) => p.number)).toEqual([1, 2, 5, 4]);
    expect(hasPriority(pr(5))).toBe(false);
  });
});

describe("#9498 the label queue-check", () => {
  type Call = [method: string, path: string, body?: any];
  const HEAD = "a".repeat(40);
  const MERGE = "c".repeat(40);

  /** GitHub's answers by `METHOD path`; an Error is thrown. */
  function github(answers: Record<string, unknown> = {}) {
    const calls: Call[] = [];
    const known: Record<string, unknown> = {
      "GET pulls/7": { head: { sha: HEAD, repo: { html_url: "https://github.com/o/r" } } },
      "GET actions/runs?branch=queue-check%2F7&per_page=100": {
        workflow_runs: [
          { id: 1, status: "completed" },
          { id: 2, status: "in_progress" },
        ],
      },
      "GET git/ref/heads/main": { object: { sha: "main" } },
      "GET git/ref/heads/queue-check/7": { object: { sha: MERGE } },
      [`GET commits/${MERGE}`]: { parents: [{ sha: "main" }, { sha: HEAD }] },
      "POST merges": { sha: MERGE },
      ...answers,
    };
    const api = (method: string, path: string, body?: unknown) => {
      calls.push([method, path, body]);
      const answer = known[`${method} ${path}`] ?? null;
      if (answer instanceof Error) throw answer;
      return answer;
    };
    const statuses = () =>
      calls.filter(([, path]) => path === `statuses/${HEAD}`).map(([, , body]) => [body.context, body.state]);
    const did = (method: string, prefix: string) => calls.filter(([m, p]) => m === method && p.startsWith(prefix));
    return { api, statuses, did };
  }
  const contexts = Object.values(CHECKS).map((check) => check.context);

  it("merges the head into main on its own branch and starts both workflows there", () => {
    const { api, statuses, did } = github();
    start(7, api);
    expect(did("POST", "merges")[0]![2]).toEqual({ base: "queue-check/7", head: HEAD });
    expect(did("POST", "actions/workflows/").map(([, path, body]) => [path.split("/")[2], body.ref])).toEqual([
      ["ci.yml", "queue-check/7"],
      ["test262-sharded.yml", "queue-check/7"],
    ]);
    expect(did("POST", "actions/runs/").map(([, path]) => path)).toEqual(["actions/runs/2/cancel"]);
    expect(statuses()).toEqual(contexts.map((context) => [context, "pending"]));
  });

  it("says so on the PR when the head conflicts with main, and starts nothing", () => {
    const { api, statuses, did } = github({ "POST merges": new Error("Merge conflict") });
    expect(() => start(7, api)).toThrow("Merge conflict");
    expect(statuses()).toEqual(contexts.map((context) => [context, "error"]));
    expect(did("POST", "actions/workflows/")).toEqual([]);
  });

  it("starts the workflows also with a login that may not set statuses", () => {
    const { api, did } = github({ [`POST statuses/${HEAD}`]: new Error("HTTP 403") });
    start(7, api);
    expect(did("POST", "actions/workflows/")).toHaveLength(2);
  });

  // Run 2 is the one of `github()` that has not completed: this one, while it reports.
  const run = { sha: MERGE, branch: "queue-check/7", runId: 2, url: "https://run" };

  it("is green only when every gating job succeeded", () => {
    for (const [result, state] of [
      ["success", "success"],
      ["failure", "failure"],
      ["skipped", "failure"],
      ["cancelled", "failure"],
    ]) {
      const { api, statuses } = github();
      report("ci.yml", { ...run, needs: { quality: { result }, "equivalence-gate": { result: "success" } } }, api);
      expect(statuses()).toEqual([["queue check: CI", state]]);
    }
  });

  it("deletes the branch with the last result, not before", () => {
    const needs = { quality: { result: "success" } };
    const last = github();
    report("ci.yml", { ...run, needs }, last.api);
    expect(last.did("DELETE", "git/refs/heads/queue-check/7")).toHaveLength(1);
    const first = github();
    report("ci.yml", { ...run, runId: 3, needs }, first.api);
    expect(first.did("DELETE", "git/")).toEqual([]);
  });

  it("does not report a run that a later check replaced", () => {
    const { api, statuses } = github({ "GET git/ref/heads/queue-check/7": { object: { sha: "newer" } } });
    report("ci.yml", { ...run, needs: {} }, api);
    expect(statuses()).toEqual([]);
  });

  it("starts workflows that take the inputs and report back", () => {
    for (const [file, { inputs }] of Object.entries(CHECKS)) {
      const workflow = readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), "utf8");
      for (const input of Object.keys(inputs)) expect(workflow).toMatch(new RegExp(`^      ${input}:$`, "m"));
      expect(workflow).toContain(`run: node scripts/queue-check.mjs report ${file}`);
    }
  });
});
