---
id: 9934
title: "A queued pull request that conflicts with main no longer holds others back"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: ci
area: ci
goal: dev-velocity
related: [9584, 9907]
---

# #9934: only a queued pull request that can land holds others back

## Problem

The sweep keeps a PR out of the merge queue while it conflicts with one ahead of it (#9584). The PR ahead may conflict
with main itself by then, because main moved on after it was queued. GitHub drops such a PR, but only when its turn
comes, hours later in a long queue.

On 2026-12-27, 01:38Z, five queued PRs were in this state (9638, 9643, 9644, 9647, 9653; all with two or three merge
bases, see #9907). 9643 held back 9692, and 9644 held back 9619, on which two further pieces of work waited. 9692 has no
conflict with main and shares only `package.json` and the lock file with 9643.

## Implementation Plan

- `firstConflict` (`scripts/lib/queue-conflicts.mjs`) takes an optional test `leavesQueue(head)` and passes over a PR
  ahead for which it holds. It is asked only for a PR that conflicts, so a sweep without conflicts reads no more.
- The sweep passes a test for a conflict with main's current commit. The `priority` label does not: a labelled PR still
  holds others back until it has landed.

Acceptance: a PR whose only conflict is with such a queued PR is queued; any other conflict still holds it back.

## Result

As planned. Taking such a PR out of the queue at once is left open: one that contains the head of a PR ahead of it can
conflict with main only until that one has landed.
