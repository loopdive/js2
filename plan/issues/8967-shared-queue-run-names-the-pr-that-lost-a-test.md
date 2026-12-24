---
id: 8967
title: "A red test262 run shared by several queue entries names the PR that lost the tests"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: ci
area: ci
goal: dev-velocity
related: [3914, 7551, 8474, 8545, 8819, 8956]
---

# #8967: a red shared run names the PR that lost the tests

## Problem

Two queue entries can share one test262 run: only the last one is measured (`scripts/queue-test262-batch.mjs`). When that
run is red, it names the lost tests but not the PR. `auto-park` holds nobody, because the entry's base is not on main
(#8545), so every entry is measured again in full: 14 to 17 minutes and about 61 runners each (queue runs of 2026-12-24,
08:15Z to 08:59Z, jobs API). With more than two entries per run this would cost more than sharing saves. GitHub's queue
has no search of its own.

## Implementation Plan

- `scripts/test262-blame-queue-entry.mjs` (new) repeats only the lost tests on the commit of each earlier entry, oldest
  first. The first commit where a test fails is the entry that lost it. A test that passes on all of them was lost by
  the last entry. A timeout or a missing row blames nobody. At most 50 tests are repeated.
- It runs in the merge job, before that job fails: afterwards the queue rebuilds, and the sweeper cancels the run. No
  new job, no extra runner, and only when the run is red.
- The result is one annotation. `auto-park` reads it when the base is not on main and holds exactly the named PRs. It
  first confirms each one: the commit is part of the red run, it merged that PR, and the PR still has that head. The
  run that wrote the annotation executed the measured code, so it is not trusted.
- The other entries go back through the queue. A few repeated tests are no verdict on a whole entry.
- Refactored on the way: the single-worker rerun moves out of `test262-edition-verdict.sh` into
  `scripts/test262-rerun-paths.sh`, which both users call; one function writes the error annotations; the check that a
  queue commit tested the PR's present head is one function in `auto-park`.

## Limits

- Only test262. `quality` and `equivalence-gate` run on every entry, and a failure there is still attributed once the
  base has landed.
- A loss that a later entry repairs in the same run does not show, as in every shared run.

## Result

Tried on this compiler with three stacked commits, the second of which breaks the `void` operator, and three "lost" tests
(two of `void`, one of addition): the second commit was named for the two `void` tests, the last one for the third. 45 s
for two measured commits on 4 cores, each with its own install and bundles.

## Acceptance criteria

- `tests/issue-8967-queue-entry-blame.test.ts`: the search names the first entry that fails and repeats only open tests;
  `auto-park` holds the named entry, and nobody the queue does not confirm.
- `scripts/test262-ir-pages-artifacts.test.mjs`: the search runs in the queue only, before the job fails.
