---
id: 9068
title: "A merge-queue entry behind a failed one waits instead of measuring test262"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: ci
area: ci
goal: dev-velocity
related: [8975, 9047]
---

# #9068: a merge-queue entry behind a failed one waits instead of measuring test262

## Problem

An entry that fails a check but is not at the head of the queue keeps its place until everything ahead of it has landed.
Then the queue drops it and rebuilds every entry behind it. Until then those entries measured test262 for nothing.

On 2026-12-24 PR 8856 failed at 14:15:51Z behind PR 8862. PRs 8872 and 8873 (runs 51602576764, 51603394083) then started
48 shards each behind it. They took runners from the resumed run of PR 8862 (51601649916, attempt 2), which needed 27
minutes from its shard matrix to its last shard. All groups behind 8856 were rebuilt at 14:39Z.

## Implementation Plan

- `scripts/lib/queue-share.mjs`: one helper, `beforeFailure`, cuts a chain at its first failed entry. `planStep` uses it
  for the entries ahead and behind, `commitToResume` for the whole chain. It replaces their own walks over the chain.
- Behind a failed entry (its test262 run is red, or the queue calls it unmergeable) an entry waits, at most the 20
  minutes that every wait has, and then measures.
- An entry in front of a failed one no longer defers to a run behind it, and is resumed even if such a run is live.

## Acceptance criteria

- [x] Nobody behind a failed entry measures; nobody in front of it defers to a run behind it.
- [x] In the minute-by-minute model a PR that fails another check costs at most 5 runs for 12 PRs (6 before).
- [x] No wait is unbounded.
- [ ] After landing: a plan step behind a failed entry logs a wait.

## Result

As planned. Both new tests in `scripts/queue-test262-batch.test.mjs` fail with the old rules.
What this does not change: the other checks (`ci.yml`) still run behind a failed entry.
