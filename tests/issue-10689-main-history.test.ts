// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#10689) CI fetches as much history as it takes to find where HEAD left main, and no more.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const script = resolve(import.meta.dirname, "../scripts/fetch-main-history.sh");
// Inside the pre-push hook these variables name the real repository.
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
const main = (depth: number) =>
  `fetch --no-tags --filter=blob:none --depth=${depth} origin +refs/heads/main:refs/remotes/origin/main`;
const head = (depth: number) => `fetch --no-tags --filter=blob:none --deepen=${depth} origin abc123`;

describe("an interrupted transfer", () => {
  function run(failAt: string, message: string, persistent = false) {
    const mock = `
      retried=no
      sleep() { retried=yes; }
      git() {
        case "$1" in merge-base | rev-list) echo fork; return ;; esac
        echo "$*" >&3
        [ "$*" = "$FAIL_AT" ] || return 0
        if [ "$retried" = yes ] && [ "$PERSIST" = false ]; then return 0; fi
        echo "$MESSAGE" >&2
        return 128
      }
      exec 3>&1
      set -- abc123
      source "$SCRIPT"
    `;
    const env = { ...process.env, SCRIPT: script, FAIL_AT: failAt, MESSAGE: message, PERSIST: String(persistent) };
    const { status, stdout } = spawnSync("bash", ["-c", mock], { encoding: "utf8", env });
    return { status, calls: stdout.split("\n").filter((line) => line.startsWith("fetch ")) };
  }

  it("is retried once with the same depth and ref", () => {
    expect(run(main(20), "fatal: protocol error: bad pack header")).toEqual({
      status: 0,
      calls: [main(20), main(20), head(20)],
    });
    expect(run(head(20), "fatal: early EOF")).toEqual({ status: 0, calls: [main(20), head(20), head(20)] });
  });

  it("stops the job on a missing ref or another broken pack", () => {
    expect(run(main(20), "fatal: couldn't find remote ref main")).toEqual({ status: 128, calls: [main(20)] });
    expect(run(main(20), "fatal: bad pack header", true)).toEqual({ status: 128, calls: [main(20), main(20)] });
    expect(run(head(20), "fatal: early EOF", true)).toEqual({
      status: 128,
      calls: [main(20), head(20), head(20)],
    });
  });
});

describe("the place where HEAD left main", () => {
  const root = mkdtempSync(join(tmpdir(), "main-history-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const env = {
    ...cleanEnv,
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@t",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@t",
  };
  const gitIn =
    (dir: string) =>
    (...args: string[]) =>
      execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env, stdio: ["ignore", "pipe", "ignore"] }).trim();

  /** Main with `ahead` merges since the queue commit left it, the last of a branch from before that place. */
  function checkout(ahead: number) {
    const origin = join(root, `origin-${ahead}`);
    const clone = join(root, `clone-${ahead}`);
    execFileSync("git", ["init", "-q", "-b", "main", origin], { env });
    const git = gitIn(origin);
    git("config", "uploadpack.allowFilter", "true");
    git("config", "uploadpack.allowAnySHA1InWant", "true");
    const commit = (name: string) => git("commit", "-q", "--allow-empty", "-m", name);
    commit("old");
    git("branch", "late");
    commit("fork");
    const fork = git("rev-parse", "HEAD");
    git("checkout", "-q", "-b", "pr", "late");
    commit("pr");
    git("checkout", "-q", "-b", "queue", "main");
    git("merge", "-q", "--no-ff", "-m", "queue", "pr");
    const queued = git("rev-parse", "HEAD");
    git("checkout", "-q", "main");
    for (let i = 0; i < ahead; i++) commit(`main ${i}`);
    git("checkout", "-q", "late");
    commit("late");
    git("checkout", "-q", "main");
    git("merge", "-q", "--no-ff", "-m", "late", "late");
    execFileSync("git", ["init", "-q", clone], { env });
    const inClone = gitIn(clone);
    inClone("remote", "add", "origin", `file://${origin}`);
    inClone("fetch", "-q", "--depth=2", "origin", queued);
    inClone("checkout", "-q", queued);
    const { status, stdout } = spawnSync("bash", [script, queued], { cwd: clone, encoding: "utf8", env });
    return { status, stdout, fork, found: inClone("merge-base", "origin/main", "HEAD") };
  }

  it("is found with 20 generations", () => {
    const { status, stdout, fork, found } = checkout(5);
    expect({ status, found }).toEqual({ status: 0, found: fork });
    expect(stdout).not.toContain("not within");
  });

  // `--deepen` moves the limit of main too, so main has to be more than twice 20 commits ahead.
  it("is found with 200 where 20 show only an older common commit", () => {
    const { status, stdout, fork, found } = checkout(45);
    expect({ status, found }).toEqual({ status: 0, found: fork });
    expect(stdout).toContain("not within 20 generations");
  }, 30_000);
});
