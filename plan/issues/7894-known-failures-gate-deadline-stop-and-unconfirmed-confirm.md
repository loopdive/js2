---
id: 7894
title: "known-failures gate: the runner-broken stop blames the runner when the deadline cut the run; unconfirmed confirm re-runs keep a first-run status"
status: done
completed: 2026-12-06
assignee: ttraenkler/T-main-red2
created: 2026-12-06
updated: 2026-12-06
priority: low
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ci
goal: ir-full-coverage
sprint: current
depends_on: [7876]
related: [7860]
---

# #7894 — Deadline vs broken-runner stop; unconfirmed status changes

## Problem

The fresh review of PR #7927 (#7876) approved it with two Low findings, which the lead routed here (2026-12-06):

1. **L1, the wrong cause in the log.** #7876's stop (`r.timedOut && r.started.size === 0`) also fires when the deadline,
   not the cap, ended a serial invocation. A healthy run whose deadline lands before vitest starts a file is then
   reported as `started nothing in 180 s` (the cap), instead of `passed its deadline`. The outcome is the same: the
   file is unscored and the run fails.
2. **L2, a confirm re-run with no result keeps the first-run status.** In `confirmChanges`
   (`scripts/known-failures-gate.mjs`), a candidate whose serial re-run produced no result hits `if (!again) continue;`
   and keeps its first-run status. Example: a baseline-red file that passed once, with a broken runner on the
   re-run. Its unconfirmed green stands, and a later `--update-on-decrease` could bank it. This already happens on main;
   #7876 only makes it quick.

## Implementation Plan

In `scripts/known-failures-gate.mjs`:

- **L1:** guard the stop with `untilDeadlineMs() > 0`. When the deadline ended the invocation, the loop continues and
  `pastDeadline` reports the stop on the next turn, as on main.
- **L2:** `confirmChanges` returns `{ flakes, unconfirmed }`. The caller throws when `unconfirmed` is non-empty, so the
  run exits 2 (the existing infrastructure-failure path), and the shard job fails, banking nothing.

Tests, in `tests/issue-7860-known-failures-incomplete-shard.test.ts`, on real vitest runners:
- a broken runner, with the deadline about 3 s away and a 60 s cap: the log blames the deadline;
- the end-to-end gate on a fixture: a baseline-red file passes, and writes a marker that makes the runner hang on the
  confirm re-run. The gate must exit 2 and name the file.

The broken-runner fixture becomes one shared helper, which the existing #7876 row also uses.

Acceptance: both new rows fail on #7927's gate; the file's other rows and the other gate tests stay green.

## Result

Done as planned.

- **Tests:** `tests/issue-7860-known-failures-incomplete-shard.test.ts` passes 12/12. The deadline row takes about 3 s
  and the confirm row about 7 s. Against #7927's `known-failures-gate.mjs` both new rows fail:
  - the deadline row: the log says `started nothing`;
  - the confirm row: no "unconfirmed" error.
- **Other gate tests:** `issue-7014`, `issue-7014-integrity` and `known-failures-gate` stay green.

**Review of PR #7930 (`4b28e4b9`): REQUEST-CHANGES**, one High, one Medium and two Lows. All are handled:
- **High: the failed shard's partial stayed `complete` with the unconfirmed green, and the post-merge bank banked it.**
  The first pass's `onProgress` had written a complete partial, and the gate returned 2 before rewriting it.
  `promote-baseline` fetches partials whatever the job's result. Fix: drop the unconfirmed files from the results and
  rewrite the partial (`complete: false`) before failing. The confirm row now sets `SHARD` and `PARTIAL_OUT`, and
  asserts an incomplete partial that does not list the file as passing.
- **Medium: candidates past `KNOWN_FAILURES_CONFIRM_MAX` were banked on one run.** A known-red file that passed once
  past the cap now keeps its baseline status: red, with the reason `not confirmed alone (over <max> candidates)`. The
  truncation is logged. A new red past the cap stays red, the conservative side. Covered by a new row: cap 1 and two
  fixed candidates, so exactly one is held back.
- **Low: the deadline cutting the last file was named nowhere.** After each serial invocation that timed out, the
  loop now asks `pastDeadline` and stops, so the last file's cut is reported too. The deadline row now uses a single
  file, which is the last-file case.
- **Low: fail versus keep the baseline status.** Failing is kept, for an unconfirmable re-run (a broken runner), so the
  breakage is visible, as #7860 does; the High fix makes it safe. The cap case keeps the baseline status instead,
  because it is a deliberate budget, not a failure.

The file passes 13/13, and the three changed or new rows fail on `4b28e4b9`'s gate.

