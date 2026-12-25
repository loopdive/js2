---
id: 9498
title: "A priority label that keeps conflicting PRs out of the queue, and the queue's checks before queueing"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: ci
area: ci
goal: dev-velocity
related: [2560, 7559, 7860, 8864, 9112]
---

# #9498: a priority label, and the queue's checks before a PR is queued

## Problem

On 2026-12-25 PR 9278 (29 older PRs in one) fell out of the queue twice, at 17:29 for a ratchet and at 18:37 for one
lost test262 test (Berlin time). Both checks run only in the queue. While it was being repaired, new PRs that change the
same files landed first, and it had to be merged and tested again. As a stopgap all lanes kept new PRs as drafts, which
also stopped the ones that touch nothing in common.

## Implementation Plan

1. **Label `priority`.** `scripts/lib/queue-priority.mjs` answers for one PR whether it waits, with the file comparison
   that `pr-file-overlap` uses (`findPathOverlaps`, #7559). The sweep in `scripts/enqueue-green-prs.mjs` asks it after all
   other conditions, so file lists are read only for PRs that would be queued now. `auto-arm-merge.yml` arms no
   other PR while a labelled one is open: GitHub would queue it without asking.
2. **Label `queue-check`.** A dispatched `CI` already runs nearly everything a queue run does (#7860). The input
   `queue_check` adds the changed root tests and leaves out the advisory root suite. In `Test262 Sharded` it selects the
   queue's scope and, with the merge commit's first parent, the queue's baseline. `scripts/queue-check.mjs`
   creates that merge on a branch of its own, so no result lands on the PR but the two statuses.
3. The last job of each workflow reports. A `workflow_run` listener would not do: GitHub starts none for a run
   that was dispatched with the workflow token (no `test262-ir-site-refresh` run exists for the completions of runs
   51806878881 and 51791925357).
4. Slimmer on the way: the sweep's two copies of the check evaluation and five of the error formatting are one each.

Not covered: a PR queued by hand, and one that is queued already.

## Acceptance criteria

- `tests/issue-9498-queue-priority-and-check.test.ts`: who waits and who does not, what is started, what is reported.
- `scripts/test262-ir-pages-artifacts.test.mjs`: a queue check plans exactly what a queue run plans.
- One trial run on a real PR.
