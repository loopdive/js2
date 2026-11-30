---
id: 7669
title: "Pre-push: the time bound for changed root tests scales with the number of files"
status: done
completed: 2026-11-29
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

## Result

### Measurement (2026-11-29, this 4-core / 16 GB box, two other agents working)

The 8 root test files `claude/7557-function-call` (fe07febe12) changes against
main, each alone, as the selector runs them (one vitest process, single fork,
2 GB old space). The 1-minute load was under 3 at each start and rose to 3–5
during some runs, so these are times under moderate load, not on a quiet box.

| File | Alone | Two at a time |
| --- | ---: | ---: |
| `issue-7352-arrays` | 164 s | 182 s |
| `issue-7354-f1-function-kind` | 39 s | 40 s |
| `issue-7354-f1b-function-objects` | 40 s | 49 s |
| `issue-7354-m-prototype-premise` | 32 s | 45 s |
| `issue-7354-p1-method-values` | 132 s | 139 s |
| `issue-7354-t2-typeof-standard-globals` | 30 s | 34 s |
| `issue-7557-function-call` | 351 s | 404 s |
| `issue-7580-object-statics` | 292 s | 288 s |
| **Wall time** | **1080 s** | **692 s** |

- One at a time the 8 files need 18 of the old 20 minutes: the fixed bound had
  two minutes of slack for them, and none for 13 files.
- Two at a time saves 36 % of the wall time; a file runs up to 15 % slower
  (one small file 40 %, 13 s).
- No single command may run longer than 9 minutes on this box, so the
  two-at-a-time run was done as two lists (5 files: 404 s, 3 files: 288 s) and
  the one-at-a-time wall time is the sum of the single runs. One uninterrupted
  run of all 8 was not made.
- Memory: the process tree of the two heaviest files running together
  (`issue-7557` + `issue-7580`) peaked at 4.5 GB resident (sampled every 2 s,
  2 GB old space each). The hook's default old space is 4 GB per file, so the
  ceiling for two jobs is about 9 GB; that is why two jobs need >= 12 GB. A
  single file's peak was not sampled the same way.

### What shipped

- **Allowance: 540 s per file**, at least 1200 s in total. 540 = the slowest
  known file (351 s) plus half. 8 files get 72 minutes, 13 get 117, the cap of
  20 gets 3 hours. It is a ceiling against a hang, sized so that a branch whose
  every file is as slow as the slowest still passes.
- **Two files at a time by default** on a box with >= 4 cores and >= 12 GB,
  else one; `CHANGED_ROOT_TESTS_JOBS` overrides. It shipped because the pool is
  the only run path (one file at a time is the same code with `-P 1`), so it
  costs no second mechanism.
- **The bound lives in `scripts/hooks/changed-root-tests.sh` only.** The hook
  runs the selector and blocks when it fails. Pre-commit's
  `pnpm run test:changed-root` is now bounded too, and so needs
  `timeout`/`gtimeout` when a root test file changed (pre-push already did).
- **CI** calls `--run-list`, which is not bounded and needs no `timeout`. What
  changes there: on a runner with >= 4 cores and >= 12 GB the shard's files run
  two at a time, and their logs are printed after the pool instead of live.
- `CHANGED_ROOT_TESTS_BASE` is announced on stderr when set. CLAUDE.md no
  longer recommends it for stacked branches.

### Tests

`tests/hooks/changed-root-tests.test.ts` (stub `pnpm`, stub `timeout` that
records the bound): the bound grows with the file count and keeps the floor; a
failing file blocks, its log comes first, the unreached are listed; two at a
time, a failure lets the running file finish and starts no new one; a timeout
exits 1, kills the running file, names bound / cut off / not reached and does
not mention `--no-verify` or the base override; an interrupt stops the running
file; no `timeout` refuses, `--run-list` runs without it; a bad job count is
refused. `tests/hooks/pre-push-pushed-refs.test.ts`: a failing selector blocks
the push.

Each new row was seen failing against a broken script (constant bound, no
stop-after-failure check, no interrupt forwarding).

The plain bounded path was also run for real: two changed files on the 7557
checkout through `pnpm run -s test:changed-root`, both passed, bound 1200 s.

### Not done

- No run on macOS (BSD `xargs -P`, `gtimeout`, `sysctl hw.memsize` are used as
  documented, untested here).
- The timeout path was tested with a stub runner only, not with a real vitest
  process tree.
