---
id: 8870
title: "The coordination thread is full: PR 8775 continues it"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: ci
area: ci
goal: dev-velocity
related: [7537, 7559]
---

# #8870: the coordination thread is full

## Problem

GitHub closes a pull request's comments at 2,500. PR 7526 reached that on 2026-12-23 at 18:45 UTC; every further post
fails with 403. The lanes can no longer announce anything there, and `scripts/test262-post-merge-alarm.mjs` can no
longer post an incident.

## Implementation Plan

- PR 8775 (draft, `hold`, never merged) continues the thread; 7526's title and description point to it.
- The number was spelled in three scripts. `scripts/lib/coordination-pr.mjs` now holds it once, for the post-merge
  alarm, `pr-file-overlap.mjs` and `pre-dispatch-gate.mjs`.
- CLAUDE.md, the handbook, `docs/ci-policy.md`, `plan/method/` and the developer role name the new pull request. The
  handbook says how to find them for the next successor.

## Validation

`tests/issue-7559-pr-file-overlap.test.ts` pins the text with the number. No reference to 7526 as the live thread is
left in CLAUDE.md, `docs/`, `scripts/`, `plan/method/` or `.claude/`.
