---
id: 9619
title: "A pull request runs its changed tests and the queue's ratchets before it is queued"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: easy
reasoning_effort: medium
task_type: infrastructure
area: ci
goal: ci-hardening
---

# The pull request finds out what the merge queue would reject

## Problem

Queue runs of the workflow CI that failed between 2026-12-24 12:00Z and 2026-12-25 23:00Z: 96. In 71 of them a changed
root test file failed. 17 failed in a file that the PR itself changes (15 PRs); most of the others are entries behind such
a one, or PRs that a pinned test caught. Ratchets, stack balance, format and guards account for the rest.

A pull request ran none of that since #7558. The push hook runs it, but only in clones where it is installed. Each red
entry costs the entries behind it a round of 17 to 28 minutes.

## Implementation Plan

- `ci.yml`: `quality-lane` also runs on a pull request that is not a draft, with the three `root-tests` shards as its
  only lanes. Same steps, same selector, on the PR's merge with main. The selection no longer distinguishes
  `queue_check` from other manual runs: everything but a push selects.
- `test262-sharded.yml`: the cheap gate calls `scripts/hooks/quality-ratchets.sh HEAD^1 --all` in place of its own
  import-cycle step. `--all` adds the gates the hook leaves out for time (dead exports, silent fallbacks, stack balance)
  and those it runs elsewhere (issues, size budgets). One list, used by the hook and the PR.
- `enqueue-green-prs.mjs`: `classifyChecks` waits for a running `quality-lane` check. A red one already kept a PR out.

Not moved to the PR: `guards`, `speed`, the dogfood floor and the compile-time budget. They need more runner time, and
failed for few causes in the period.

## Acceptance criteria

- A PR whose changed root test fails is red before the queue, and the sweep does not queue it.
- A draft starts no test shard.
- `quality` stays skipped on a pull request, so the ruleset's required checks do not change.
- The merge queue runs the same lanes as before.

## Result

- The ratchets with `--all` took 57 s on a 4-core box. The import cycles, which the gate already ran, are 6 s of that.
- In the queue a root-tests shard has a median of 3.4 min for all entries of a group (60 green runs of 2026-12-25). A
  shard without a selected file ends before it installs anything.
