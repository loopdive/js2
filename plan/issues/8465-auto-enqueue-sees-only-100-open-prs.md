---
id: 8465
title: "auto-enqueue sees only the newest 100 open PRs, so older ones never enter the merge queue"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: ci
area: ci
goal: ci-hardening
related: [7553, 2560]
---

# #8465: auto-enqueue sees only the newest 100 open PRs

## Problem

`scripts/enqueue-green-prs.mjs` lists open PRs with `gh pr list --limit 100`, which returns the newest ones. With more
than 100 open, the oldest are not skipped with a reason: they do not appear in the sweep at all.

Measured on 2026-12-22 (run 51020954479 of `auto-enqueue.yml`, 09:21 UTC): 124 PRs open, the log reads
"100 open, 57 already queued" and ends at #8378. PRs 8358, 8376 and 8377 were ready, green and without `hold`, and no
sweep named them. 8358 had been ready since 08:42 UTC.

Two GraphQL reads of the same script have the same limit: the author associations (a missing PR counts as untrusted)
and the queue snapshot (a missing entry would be enqueued again, against the no-re-touch rule of #2560).

## Implementation Plan

- `connectionNodes(queryPage)` follows a GraphQL connection to its last page. Both reads use it.
- `openPrs` asks for up to 1000 PRs; `gh` pages internally. It takes its runner as a parameter, as `requiredCheckNames`
  does, so a test can check the limit without GitHub.
- No eligibility rule changes.

Acceptance: a test with 124 open PRs fails on the old code and passes on the new; the existing enqueue tests pass.

## Result

As planned. Tests: `tests/issue-8465-enqueue-sees-every-open-pr.test.ts`.
