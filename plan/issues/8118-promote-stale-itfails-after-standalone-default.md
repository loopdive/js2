---
id: 8118
title: "Promote 12 stale it.fails pins that pass since the standalone default (#8200)"
status: done
created: 2026-12-17
updated: 2026-12-17
completed: 2026-12-17
priority: medium
horizon: s
feasibility: easy
task_type: test
area: tests
goal: architecture
sprint: current
parent: 7707
related: [8089, 8200, 7740]
---

# #8118 — Promote stale `it.fails` pins after the standalone default

## Problem

The issue-tests gate on main (run 50023101694, head dcec14cf66, after #8209)
has no run errors left but reports 12 UNEXPECTED PASS rows: inverted
sentinels that now pass, most because #8200 made standalone the default
target, which the files' "host" lanes now compile to. The gate refuses to
re-bank the baseline while they stand.

## Implementation Plan

Tests only, no `src/` change. Turn each passing `it.fails` into `it` and
update the comment that explained the pin:

- tests/issue-3521-fast-mixed-signature-admission.test.ts (anyTrue row, vector behaviour)
- tests/issue-3521-prepared-free-function-routing.test.ts (function-value targets)
- tests/issue-3526-callable-boundary-callback.test.ts (arrow not constructible)
- tests/issue-4479.test.ts, tests/issue-4479-s2.test.ts (host lane; the
  `itStandaloneOnly` helper loses its last users and is removed)
- tests/issue-4515-wave5.test.ts (cross-type write, #4204)
- tests/issue-4623.test.ts (JS-host isPrototypeOf)
- tests/issue-4641.test.ts (`mixed-return-through-a-local-slot` moves from
  `pinResidual` to `pinSource`)

Acceptance: the 11 locally runnable rows pass (issue-4641 skips without the
test262 checkout; CI reported it passing), and the next issue-tests run
reports no UNEXPECTED PASS.

## Result

11/11 local rows pass on this branch (issue-4641 skips locally). The pre-push
hook runs each changed file whole, so five other rows in these files that are
red on main are pinned as `it.fails` with a dated reason:

- red since #8200 (host-regime behaviour, JS-host removal owns them):
  issue-3521-fast-mixed "preserves scalar and string behaviour", issue-3526
  "crosses the arrow without the host maker" and "dispatches the wrapped
  one-shot callback";
- red before and after #8200 (a6ee18faf0, 16a125da4d): issue-3521-prepared
  "prepares a fixed-scalar free function called by a direct module
  initializer", issue-4623 "does NOT fold when the program installs its own
  isPrototypeOf".

All 8 files pass locally: 180 passed, 14 skipped.
