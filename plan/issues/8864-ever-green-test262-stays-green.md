---
id: 8864
title: "A test262 test that was ever green stays green: gate ES2015 in the queue, measure the rest after the merge"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: ci
area: ci
goal: ci-hardening
related: [7537, 7551, 8833]
---

# #8864: a test262 test that was ever green stays green

## Problem

Project lead, 2026-12-23: every test262 test that was ever green must keep passing in CI, and every test up to ES2015
must run there. The merge queue gates ES5 only. A lost test of any other edition showed up in the next full IR
measurement, up to six hours later, as a lower total: no list of tests, no PR named.

## Implementation Plan

Measured on the full IR run 51335129021 (main 3151f56d15, 2026-12-23 12:43 UTC): 8,987 ES5 files, 11,729 ES2015 files
and about 9,500 passing tests of other editions or without one, so about 30,200 files.

Cost, estimated from a local sample of 650 files (seconds per file by group), scaled to the CI shard times of that run
and of queue run 51389404428. The same estimate gives 644 runner-minutes for the full corpus; the run took 672.

| Scope | Runner-minutes of tests | With shard setup |
|---|---|---|
| ES5 (the queue before) | 95 (measured) | 2.1 runner-hours, 40 shards (measured) |
| ES5 and ES2015 (the queue now) | about 255 | about 5 runner-hours, 48 shards |
| every other ever-green test (after the merge) | about 105 | about 1.9 runner-hours, 12 shards |

Decision (project lead, 2026-12-23 17:36 UTC), from three options with these costs: the queue gates everything through
ES2015, the rest runs on main after the merge.

- `scripts/test262-current-edition.json`: `gatedThrough: ES2015`, 48 shards. `edition` stays ES5, the row the site
  shows fresh; the queue's artifact names that edition's files in `edition-paths.txt`.
- `scripts/test262-edition-scope.ts`: a scope is a predicate over file and edition; `gated` and `protected` split the
  corpus without a gap. The comparison, the timeout watch and the single-worker re-check are reused, and the
  completed-edition rule doubles as the ever-green rule. The report also lists older losses.
- `scripts/test262-evergreen.ts` (new): the ever-green list. It is carried in the lane's own artifact and extended by
  every full measurement of main. Nothing is committed.
- `scripts/test262-post-merge-alarm.mjs`: the lane's name and wording come from one table.
- `.github/workflows/test262-protected.yml` (new): one run at a time on main, 12 shards, 6 at once.
- `scripts/test262-run-shard.sh` (new): the "run a shard, refuse partial evidence" step, which three workflows carried
  as a copy.

The first queue run compares ES5 with the last ES5 measurement; ES2015 has no baseline yet, so it is gated from the
second run on.

Acceptance: `tests/issue-8864-protected-test262.test.ts` and the workflow control tests.

## What this trades away

- A queue run costs about 2.4 times the runner time.
- A lost test of a later edition is found after the merge, not before it. With several PRs since the last run all of
  them get `post-merge-regression-unattributed`. Finding the one PR by re-running only the lost tests on each commit of
  the range is a possible follow-up.
