#!/usr/bin/env node
// #8967 — which queued PR lost a test, when a merge-queue run covers several.
//
//   test262-blame-queue-entry.mjs --report <edition-report.json> --from <baseline sha>
//
// Entries that share a test262 run (queue-test262-batch.mjs) are measured only
// at the last one, so a red run names tests but not the PR. This repeats just
// the lost tests on the commit of each earlier entry, oldest first: the first
// commit where a test fails is the entry that lost it, and a test that passes on
// all of them was lost by the last entry. A test that times out or yields no row
// blames nobody. The result is one annotation, which auto-park checks against
// the queue before it holds a PR.
//
// Runs inside the merge job, so the environment is the shards'. It decides
// nothing about the run: a crash here leaves the red verdict without a name.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { prNumbersFromCommitSubjects } from "./auto-park-merge-group-failure.mjs";
import { BLAME_ANNOTATION_TITLE, errorAnnotation } from "./lib/regression-annotation.mjs";
import { RECHECK_MAX_ROWS } from "./lib/test262-timeout-watch.mjs";

/** The queue entries in `git log --first-parent --reverse --format="%H %s"` output, oldest first. */
export function queueEntries(log) {
  return log.split("\n").flatMap((line) => {
    const commit = line.slice(0, 40);
    const [pr] = prNumbersFromCommitSubjects([line.slice(41)]);
    return pr ? [{ pr, commit }] : [];
  });
}

/**
 * `measure(commit, files)` gives a Map from file to status. The last entry is
 * never measured: the run that found the loss did that.
 */
export function blame(entries, lost, measure) {
  const last = entries.at(-1);
  const blamed = [];
  let open = lost;
  for (const entry of entries.slice(0, -1)) {
    if (open.length === 0) break;
    const statuses = measure(entry.commit, open);
    const files = open.filter((file) => ["fail", "compile_error"].includes(statuses.get(file)));
    if (files.length > 0) blamed.push({ ...entry, files });
    open = open.filter((file) => statuses.get(file) === "pass");
  }
  return open.length > 0 ? [...blamed, { ...last, files: open }] : blamed;
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

/** Runs `files` on `commit` in a worktree of its own, with that commit's compiler and dependencies. */
function measureCommit(commit, files) {
  if (git("rev-parse", `${commit}:test262`) !== git("rev-parse", "HEAD:test262"))
    throw new Error(`${commit} pins another test262 revision`);
  const scratch = mkdtempSync(join(tmpdir(), "blame-"));
  const cwd = join(scratch, "tree");
  const run = (command, ...args) => execFileSync(command, args, { cwd, stdio: "inherit" });
  try {
    git("worktree", "add", "--detach", cwd, commit);
    rmSync(join(cwd, "test262"), { recursive: true, force: true });
    symlinkSync(resolve("test262"), join(cwd, "test262"));
    run("pnpm", "install", "--frozen-lockfile");
    writeFileSync(join(scratch, "paths.txt"), files.join("\n") + "\n");
    run(resolve("scripts/test262-rerun-paths.sh"), join(scratch, "paths.txt"), "blame");
    const rows = readFileSync(join(cwd, "benchmarks/results/test262-recheck-blame-results-blame.jsonl"), "utf8");
    return new Map(
      rows
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .map((row) => [row.file, row.status]),
    );
  } finally {
    git("worktree", "remove", "--force", cwd);
    rmSync(scratch, { recursive: true, force: true });
  }
}

function main(args) {
  const arg = (name) => args[args.indexOf(name) + 1];
  const entries = queueEntries(git("log", "--first-parent", "--reverse", "--format=%H %s", `${arg("--from")}..HEAD`));
  if (entries.length < 2) return console.log("One queue entry since the baseline: nothing to tell apart.");
  const { regressions } = JSON.parse(readFileSync(arg("--report"), "utf8")).diff;
  // A few tests are enough to name a PR.
  const lost = regressions.slice(0, RECHECK_MAX_ROWS).map((row) => row.file);
  console.log(`Repeating ${lost.length} lost test(s) for ${entries.map(({ pr }) => `#${pr}`).join(", ")}.`);
  const blamed = blame(entries, lost, measureCommit);
  for (const { pr, files } of blamed) console.log(`#${pr} lost ${files.length} test(s).`);
  if (blamed.length > 0) console.log(errorAnnotation(BLAME_ANNOTATION_TITLE, JSON.stringify(blamed)));
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
