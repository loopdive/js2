#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#4448) Print the `tests/issue-*.test.ts` and `tests/ir/*.test.ts` files a PR
// should run.
//
// WHY THIS EXISTS: none of the six required checks executes that suite —
// `equivalence-gate` runs `tests/equivalence/` only, `quality` runs
// lint/ratchets/named files, the test262 jobs run conformance, `linear-tests`
// runs the linear subset. So an issue test file can be BORN red (#4430's was)
// or go red later (`6203320a` did, silently, for two days) with every gate
// green. Running the whole suite on every PR is too slow to be worth it, so the
// cheap 90 % is: run the files the PR itself touches, plus a tiny pinned set.
//
// (#3521 R2-T1) `tests/ir/*.test.ts` had the same gap and it cost the same way:
// `cb733cde37` reddened `tests/ir/fnctor-producer.test.ts` and `0f42c1fde4`
// reddened `tests/ir/counted-string-append-provenance.test.ts`, both unseen.
// Note what each half of this change does and does not catch: BOTH of those
// commits are src-only, so the directory regex below — which matches changed
// TEST paths — would not have selected either. What catches a src-driven red
// is the PIN; the regex catches the case where a PR touches a tests/ir file
// itself. Only the six R2-named files are pinned (fatal), 44.8 s of wall clock
// against 140.8 s for all 19 green ones, so the 13 unpinned green files stay
// invisible to a src-only PR — that residue is deliberate, not closed.
//
// Deliberately NOT a required check — see docs/ci-policy.md §7. A changed issue
// test may be red for reasons the PR is not responsible for (the suite is not
// clean on main today), so this reports rather than blocks.
//
// Usage:
//   node scripts/select-changed-issue-tests.mjs --pinned  [--max <n>]
//   node scripts/select-changed-issue-tests.mjs --changed [--base <sha>] [--max <n>]
//
// The two modes exist because they carry different authority. `--pinned` lists
// files verified green on main, so a failure there is a genuine regression and
// its CI step is FATAL. `--changed` lists whatever the PR touched, whose health
// on main is unknown, so its step is ADVISORY — a red non-required check drives
// `mergeStateStatus` to UNSTABLE, which `auto-enqueue` skips outright
// (#3878/#3904), and stranding a PR behind a test that was already red is a
// worse failure than the one this job exists to catch.
//
// Add --json for a JSON array from the same selection; --strict makes a failed
// changed-file diff fatal for CI discovery. Default CLI behavior is unchanged.
// Prints one path per line on stdout (empty output = nothing to run).
// Diagnostics go to stderr so stdout stays pipe-safe.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { pinnedPaths } from "./lib/prepared-agreement-pins.mjs";

// Pinned files run on EVERY code PR regardless of what changed. Keep this list
// short (it is pure wall-clock on every PR) and green on main — a red pin makes
// the job noise. Each entry names why it is worth the seconds.
const PINNED = [
  // #4448: the selector preclaim/claim-safety surface. Its 4 reds (2 of them a
  // real over-claim: local-class identity leaking through a parameter/local
  // shadow) sat invisible for two days precisely because nothing ran it.
  "tests/issue-3529-selector-preclaim.test.ts",
  // #3521 R2: the six R2-named tests/ir suites, verified green one-file-per-run
  // on the R2-T1/G1 base. A red in any of them is an R2 finding, so it is worth
  // being fatal; the other 13 green tests/ir files are not pinned (they would
  // add ~96 s of wall clock per PR and their reds are not R2's).
  // The Program-ABI fnctor producer's own admission contract.
  "tests/ir/fnctor-abi.test.ts",
  // The fnctor admission gate the R2 owner selector's carriers depend on.
  "tests/ir/fnctor-admission.test.ts",
  // Argument projection for prepared fnctor callables (63 assertions).
  "tests/ir/fnctor-argument-projection.test.ts",
  // The producer whose `:225` cold-tail signal silently reddened at cb733cde37.
  "tests/ir/fnctor-producer.test.ts",
  // Small-body inlining, which decides what a prepared owner actually emits.
  "tests/ir/inline-small.test.ts",
  // The phase-3c pass pipeline the prepared bodies are lowered through.
  "tests/ir/phase3c.test.ts",
  // #6419: files an A/B sweep found ALREADY RED on main — a module-eval
  // import cycle, a null-for-undefined array pad, a generator-method value on
  // the construct bridge, a prepared class-layout descriptor read as stale, a
  // marshal that answered `{}`, a stale standalone-drain premise, and an
  // over-broad closure-bridge assertion. The host-Promise rollback suite was
  // retired with the removed host-assisted semantic implementation (#6979).
  // Nothing ran them: PR-time runs only the files a PR TOUCHES, and the
  // post-merge detector detects without enforcing — so eleven red tests sat in
  // the repo behind a green CI. Pin them so each is fatal from now on.
  "tests/illegal-cast-closures-585.test.ts",
  "tests/issue-1058-function-hoist-facts.test.ts",
  "tests/issue-1128-dstr-tdz.test.ts",
  "tests/issue-1528-closure-construct.test.ts",
  "tests/issue-1712-capture-closure-dispatch.test.ts",
  "tests/issue-3036-late-microtask-closure.test.ts",
  "tests/issue-3520-closure-host-bridge-abi.test.ts",
  "tests/issue-6419-closure-area-red-on-main.test.ts",
];

// `tests/issue-<x>.test.ts` and `tests/ir/<x>.test.ts` — the two directories a
// PR's own changes are matched against in `--changed` (advisory) mode.
const ISSUE_TEST = /^tests\/(issue-[^/]*|ir\/[^/]*)\.test\.ts$/;

function arg(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

function git(args) {
  return execFileSync("git", args, { encoding: "utf8" });
}

function resolveBase() {
  const explicit = arg("--base");
  if (explicit) return explicit;
  for (const candidate of [process.env.PR_BASE_SHA, process.env.MERGE_GROUP_BASE_SHA]) {
    if (candidate) return candidate;
  }
  try {
    return git(["merge-base", "origin/main", "HEAD"]).trim();
  } catch {
    return "HEAD^";
  }
}

const strict = process.argv.includes("--strict");
const explicitMax = arg("--max");
if (
  strict &&
  process.argv.includes("--max") &&
  (explicitMax === undefined ||
    explicitMax.trim() === "" ||
    !Number.isInteger(Number(explicitMax)) ||
    Number(explicitMax) < 0)
) {
  process.stderr.write("select-changed-issue-tests: --max must be a nonnegative integer\n");
  process.exit(2);
}

function printFiles(files) {
  if (process.argv.includes("--json")) process.stdout.write(`${JSON.stringify(files)}\n`);
  else if (files.length > 0) process.stdout.write(`${files.join("\n")}\n`);
}

const wantPinned = process.argv.includes("--pinned");
const wantChanged = process.argv.includes("--changed");
if (wantPinned === wantChanged) {
  process.stderr.write("select-changed-issue-tests: pass exactly one of --pinned / --changed\n");
  process.exit(2);
}

if (wantPinned) {
  const files = PINNED.filter((file) => existsSync(file));
  process.stderr.write(`select-changed-issue-tests: pinned=${files.length}\n`);
  printFiles(files);
  process.exit(0);
}

const base = resolveBase();
let changed = [];
try {
  // --diff-filter=d drops deletions: a removed test file cannot be run.
  changed = git(["diff", "--name-only", "--diff-filter=d", `${base}...HEAD`])
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => ISSUE_TEST.test(line));
} catch (error) {
  // No usable base (shallow clone, unrelated histories) — fall back to the
  // pinned set rather than failing the job on a git detail.
  process.stderr.write(
    `select-changed-issue-tests: diff against ${base} failed (${error.message})${strict ? "" : "; nothing changed"}\n`,
  );
  if (strict) process.exit(1);
}

const max = Number(arg("--max") ?? 15);
// Pinned files already run in the fatal step; do not pay for them twice. (#7707) Nor for a changed
// Prepared-agreement pin: the queue's root-tests lane (scripts/hooks/changed-root-tests.sh) runs every changed root
// test file, and never drops a pin under its per-shard cap.
const alreadyRun = new Set([...PINNED, ...pinnedPaths()]);
const selected = [...new Set(changed)].filter((file) => existsSync(file) && !alreadyRun.has(file)).sort();
const capped = selected.slice(0, max);

process.stderr.write(
  `select-changed-issue-tests: base=${base} changed=${changed.length} running=${capped.length}` +
    (selected.length > capped.length ? ` (capped from ${selected.length}, --max ${max})` : "") +
    "\n",
);
printFiles(capped);
