// #9584 — the sweep finds a PR's conflict with one ahead of it before the merge queue does, and tells the owner.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { changedPaths, conflictChecker, firstConflict, reportConflict } from "../scripts/lib/queue-conflicts.mjs";

const pr = (number: number) => ({ number, headRefName: `branch-${number}`, headRefOid: `head-${number}` });

describe("#9584 conflicts are found before the queue", () => {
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

  it("asks only for PRs that share a file, and reads nothing with an empty queue", () => {
    const files: Record<number, string[]> = { 1: ["src/a.ts"], 2: ["src/a.ts", "src/b.ts"], 3: ["src/b.ts"] };
    const pairs: string[] = [];
    const access = {
      pathsOf: (number: number) => files[number]!,
      conflicts(one: string, other: string) {
        pairs.push(`${one} ${other}`);
        return true;
      },
    };
    expect(firstConflict(pr(1), [], { pathsOf: () => [][0]!, conflicts: () => true })).toBeUndefined();
    expect(firstConflict(pr(1), [pr(3)], access)).toBeUndefined();
    expect(pairs).toEqual([]);
    expect(firstConflict(pr(1), [pr(3), pr(2)], access)).toMatchObject({ number: 2, paths: ["src/a.ts"] });
    expect(pairs).toEqual(["head-1 head-2"]);
  });

  it("is not held back by a queued PR that conflicts with main itself (#9934)", () => {
    const access = {
      pathsOf: () => ["src/a.ts"],
      conflicts: () => true,
      leavesQueue: (head: string) => head === "head-2",
    };
    expect(firstConflict(pr(1), [pr(2)], access)).toBeUndefined();
    expect(firstConflict(pr(1), [pr(2), pr(3)], access)).toMatchObject({ number: 3 });
  });

  it("reads a PR's file list once", () => {
    let calls = 0;
    const pathsOf = changedPaths(() => `src/a.ts\nsrc/${++calls}.ts\n`, "o/r");
    expect([pathsOf(1), pathsOf(1), pathsOf(2)]).toEqual([
      ["src/a.ts", "src/1.ts"],
      ["src/a.ts", "src/1.ts"],
      ["src/a.ts", "src/2.ts"],
    ]);
  });

  it("comments once for each head and blocker", () => {
    const comments: string[] = [];
    const gh = (args: string[]) => {
      const body = args.find((arg) => arg.startsWith("body="));
      if (body) comments.push(body.slice("body=".length));
      return comments.join("\n");
    };
    const report = (number: number, head: string, queued?: object) =>
      reportConflict({ gh, repo: "o/r" }, { number, headRefOid: head }, queued);
    const ahead = { number: 7, paths: ["src/a.ts"] };
    report(1, "aaa", ahead);
    report(1, "aaa", ahead);
    expect(comments).toHaveLength(1);
    expect(comments[0]).toContain("Wait until #7 has landed, then merge `main` once");
    report(1, "bbb", ahead);
    report(1, "bbb");
    report(1, "bbb");
    expect(comments).toHaveLength(3);
    expect(comments[2]).toContain("conflicts with `main`");
  });

  it("leaves the sweep as the only way into the queue", () => {
    const arming = "enablePullRequestAuto" + "Merge";
    for (const file of [".github/workflows/auto-arm-merge.yml", "scripts/enqueue-green-prs.mjs"])
      expect(readFileSync(file, "utf8")).not.toContain(arming);
  });
});
