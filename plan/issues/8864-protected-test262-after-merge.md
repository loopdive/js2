---
id: 8864
title: "A test262 test that was ever green stays green: measure it on main after every merge"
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

| Scope | Runner-minutes of tests |
|---|---|
| ES5 (the queue today) | 95 (measured) |
| everything protected | about 360 |
| everything protected but ES5 (this lane) | about 265 |

In the queue the full scope would need about 100 of the 120 runners at 14 merges an hour, so it runs after the merge.

- `scripts/test262-evergreen.ts` (new): the ever-green list. It is carried in the lane's own artifact and extended by
  every full measurement of main. Nothing is committed.
- `scripts/test262-edition-scope.ts`: a scope is now a predicate over file and edition; `--editions protected` is one
  more scope. The comparison, the timeout watch and the single-worker re-check are reused unchanged, and the
  completed-edition rule doubles as the ever-green rule. The report also lists older losses.
- `scripts/test262-post-merge-alarm.mjs`: the lane's name and wording come from one table.
- `.github/workflows/test262-protected.yml` (new): one run at a time on main, 32 shards, 10 at once.
- `scripts/test262-run-shard.sh` (new): the "run a shard, refuse partial evidence" step, which three workflows carried
  as a copy.

Acceptance: `tests/issue-8864-protected-test262.test.ts`; the queue's and the legacy lane's scopes are unchanged.

## What this trades away

A loss is found after the merge, not before it, and a run covers every merge since the last one. With several PRs in
that range all of them get `post-merge-regression-unattributed`. Finding the one PR by re-running only the lost tests
on each commit of the range is a possible follow-up.
