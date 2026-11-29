---
id: 7669
title: "Pre-push: the time bound for changed root tests scales with the number of files"
status: in-progress
created: 2026-11-29
updated: 2026-11-29
assignee: ttraenkler/hook-bound
priority: high
feasibility: easy
reasoning_effort: high
task_type: ci
area: ci
goal: ci-hardening
sprint: current
horizon: s
related: [7558, 6783, 3008]
---

# #7669 — the changed-root-test bound scales with the work

## Problem

`.husky/pre-push` (#7558) ran `timeout 1200 pnpm run -s test:changed-root`: a
fixed 20 minutes for however many root test files the branch changed. The
selector runs up to 20 files, one cold vitest process each, one after the
other, and a Prepared-path test file takes one to six minutes.

- A branch with 8 changed files failed the bound twice under load and passed
  once on a quiet machine (2026-11-28/29).
- A branch with 13 changed files (#7579) could not be published at all.
- The only way out was `CHANGED_ROOT_TESTS_BASE=<later commit>`, which makes
  the hook skip files. Owner decision (2026-11-29): fix the hook, do not use
  the variable to get around it.

## Implementation Plan

All of it in `scripts/hooks/changed-root-tests.sh`, where the file list is
known. `.husky/pre-push` keeps one line: run the selector, block when it fails.

1. **Bound** = files to run × one named per-file allowance, at least 20
   minutes. The allowance comes from timing the 8 files of
   `claude/7557-function-call` one at a time.
2. **Who is bounded.** The plain run (pre-push, pre-commit,
   `pnpm run test:changed-root`). `--run-list` — the merge queue's entry — is
   not: its runners are not the machine the allowance was measured on, and the
   job has its own timeout. CI behaviour stays as it is.
3. **How.** `timeout`/`gtimeout` wraps the pool, because it kills the whole
   process tree. Without the tool the plain run is refused (the hook did that
   before; the check moves with the bound).
4. **Pool.** `xargs -P $CHANGED_ROOT_TESTS_JOBS` over line numbers; the script
   re-enters itself as `--run-one` for one file. A worker writes the file's log
   and exit status into a temp dir and starts nothing once another worker has
   failed. One code path for 1 and for N jobs. Ship N > 1 as the default only
   if measurement on the 8 files shows a gain worth it.
5. **Report.** Logs printed whole after the pool, failing ones first; then the
   lists: failed, cut off while running, not reached. A timeout names the bound
   and says what to do.
6. `CHANGED_ROOT_TESTS_BASE` stays and is announced on stderr when set.

Code-quality criterion: one run path (no separate sequential loop), the bound
computed in one place, no override variable for the bound, POSIX `sh`.

## Acceptance criteria

- Every changed root test file up to the cap of 20 runs; a failing file blocks.
- The bound grows with the file count and never drops below 20 minutes.
- With 2 jobs a failure lets the running file finish, starts no new one and
  lists the unreached.
- A timeout exits non-zero, names the bound and the files cut off / not
  reached, and never suggests `--no-verify` or the base override.
- The merge queue's `--run-list` call behaves as before.
