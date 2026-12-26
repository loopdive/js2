---
id: 9584
title: "Find a PR's conflict before the merge queue does, and tell its owner"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: easy
task_type: infrastructure
area: ci
goal: ci-hardening
related: [9498, 9579]
---

# #9584 — Conflicts are found before the queue

## Problem

A conflict with a PR that lands first costs about 40 minutes. PR 9348 on 2026-12-25 (its timeline):

| step | time |
|---|---|
| in the queue behind the PRs it conflicts with, unbuilt, nobody told | 21:28Z to 21:58Z |
| merge of main | 21:58Z to 21:59Z |
| hook before the push (24 test files on 4 cores) | 21:59Z to 22:09Z |
| checks on the PR and the next sweep | 22:09Z to 22:11Z |
| a new round in the queue | about 17 to 28 minutes |

It went back in at 22:11Z behind PR 9405, with which it conflicts again.

## Implementation Plan

- `scripts/lib/queue-conflicts.mjs` (new; takes `conflictChecker` and `changedPaths` from `queue-priority.mjs`):
  `firstConflict` merges a PR with the PRs ahead that share a file; `reportConflict` comments once per head.
- `scripts/enqueue-green-prs.mjs`: a ready PR that conflicts with a queued one is not queued. Its owner gets a comment,
  also for a conflict with main, and can merge the other PR's head at once, because the branch is not locked.
- `auto-arm-merge.yml` no longer arms auto-merge, and neither does the sweep: GitHub queued armed PRs past this check.
  Its reason (checks restarted by updates of the branch) is gone since PR CI is short and nothing updates branches.
  The workflow keeps taking held PRs and drafts out of the queue.

Acceptance: tests on a real shallow checkout; the comment appears once per head; a live PR that conflicts with a
queued one stays out of the queue and goes in after merging that one.
