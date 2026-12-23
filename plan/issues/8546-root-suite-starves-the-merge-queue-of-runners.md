---
id: 8546
title: "The root suite takes the runners the merge queue waits for"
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
goal: dev-velocity
related: [3914, 6783, 7563, 7860, 8545]
---

# #8546: the root suite takes the runners the merge queue waits for

## Problem

Measured on 2026-12-22 from the jobs API, all runs created 15:40 to 16:55 UTC, finished jobs only (93.1 runner hours):

| Runner hours | Event | Job |
| --- | --- | --- |
| 23.1 | push | `issue-tests-shard` |
| 15.2 | merge_group | ES5 edition shards (required) |
| 13.3 | merge_group | `issue-tests-shard` |
| 9.7 | workflow_dispatch | full IR measurement for the site |
| 8.3 | push | standalone shards of the completed editions |
| 5.2 | merge_group | `equivalence-shard` (required) |

- **In the queue its result is never used.** `scripts/issue-tests-baseline.json` is not seeded, so the gate is advisory.
  In all five green groups of the window all 12 shards were cancelled, because the group landed first.
- **On main every merge starts a full run** of about 8 runner hours. At 17:18 UTC seven were in progress at once.
- **`issue-tests.yml` runs the same files on push again**, six runners at a time. Its last six push runs before that one
  were cancelled while waiting.
- The effect on the queue: an ES5 shard runs 4 to 6 minutes. In run 51113941186 the 40 shards were created at 16:49:50
  and started between 16:50 and 17:01.

## Implementation Plan

- Move `issue-tests-shard` and `issue-tests-gate` unchanged into `root-suite.yml` (`workflow_call`). Only then can one
  `concurrency` group hold the whole matrix; on the matrix job itself each shard would queue alone and mix commits.
- `ci.yml`'s `root-suite` job calls it. On push: one group, no cancellation of a started run, six shards at a time. In
  the queue: only when the baseline is seeded, so the rollout of #6783 stays as planned.
- `issue-tests.yml` should keep its 6-hourly schedule and lose the push trigger. That is a PR of its own: a change to the
  file starts its whole suite on the PR (hours), and this change should not wait for it.
- The check is called `root-suite / issue-tests-gate` now; `enable-branch-protection.sh` and `docs/ci-policy.md` follow.

Not changed: the required checks, the ES5 gate, the changed and pinned root tests, the edition check on push.

Known cost: during a burst of merges not every commit gets its own root-suite run. A red file is then found on a later
commit and has to be bisected over the merges between, and the bank of #6783 finds partials for fewer commits.

Acceptance: `tests/issue-8546-root-suite-runner-use.test.ts` pins both rules; actionlint reports nothing new.
After landing: compare the start delay of the edition shards with run 51113941186.
