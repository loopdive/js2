---
id: 9579
title: "The label priority holds back only PRs that really conflict"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: easy
task_type: infrastructure
area: ci
goal: ci-hardening
related: [9498]
---

# #9579 — `priority` holds back only PRs that really conflict

## Problem

The label (#9498) kept every PR out of the merge queue that shares a file with a labelled one. On 2026-12-25 at 22:08Z,
PR 9348 carried it, was itself in conflict with main, and held back 21 finished PRs. `git merge-tree` on the heads of
22:10Z: 7 of the 21 conflict with it, 14 do not. Most shared only a list such as `scripts/compiler-boundaries.json`.

## Implementation Plan

- `scripts/lib/queue-priority.mjs`: `priorityGate` still compares the file lists first, which is cheap, and then asks
  `conflictChecker` for the pairs that share a file. That takes the merge base from the API, fetches the three commits
  without history or file contents, and lets `git merge-tree` decide. An error makes the PR wait, as before.
- `scripts/enqueue-green-prs.mjs`: passes both, and builds its `gh` and `git` from one helper.

Acceptance: a PR that shares a file without a conflict passes, a conflicting one waits, both on a real shallow
checkout; a sweep on the live PRs answers as `git merge-tree` in a full clone.
Live check 22:18Z: ten of the 21 PRs asked against 9348 in a shallow checkout: the same ten answers as the full clone, about 1.7 s each.
