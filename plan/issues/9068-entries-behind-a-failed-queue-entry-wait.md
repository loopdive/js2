---
id: 9068
title: "Queue entries share a test262 run past a conflicting entry, and wait behind a failed one"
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

# #9068: queue entries share a test262 run past a conflicting entry, and wait behind a failed one

## Problem

**A conflicting entry parted the queue.** An entry that conflicts with the ones ahead stays in the queue as `UNMERGEABLE`
without a commit, and GitHub builds the next entry past it. `queueChain` stopped there, so every entry behind it measured
on its own. The plan step's log (#9047) showed it on 2026-12-24 at 16:06:45Z (run 51619763181): positions 1, 2 and 4 were
stacked on each other, position 3 had no commit. Three entries measured where one would do.

**Behind a failed entry, runs are wasted.** An entry that fails a check but is not at the head of the queue
keeps its place until everything ahead of it has landed. Then the queue drops it and rebuilds every entry behind it.
Until then those entries measured test262 for nothing.

On 2026-12-24 PR 8856 failed at 14:15:51Z behind PR 8862. PRs 8872 and 8873 (runs 51602576764, 51603394083) then started
48 shards each behind it. They took runners from the resumed run of PR 8862 (51601649916, attempt 2), which needed 27
minutes from its shard matrix to its last shard. All groups behind 8856 were rebuilt at 14:39Z.

## Implementation Plan

- `scripts/lib/queue-share.mjs`: one helper, `beforeFailure`, cuts a chain at its first failed entry. `planStep` uses it
  for the entries ahead and behind, `commitToResume` for the whole chain. It replaces their own walks over the chain.
- `queuedEntries` leaves out the entries without a commit that the queue calls unmergeable. The script reads the whole
  queue, so such entries do not use up the five that a chain can hold.
- Behind a failed entry (its test262 run is red, or the queue calls it unmergeable) an entry waits, at most the 20
  minutes that every wait has, and then measures.
- An entry in front of a failed one no longer defers to a run behind it, and is resumed even if such a run is live.

## Acceptance criteria

- [x] Entries around a conflicting one share a run.
- [x] Nobody behind a failed entry measures; nobody in front of it defers to a run behind it.
- [x] In the minute-by-minute model a PR that fails another check costs at most 5 runs for 12 PRs (6 before).
- [x] No wait is unbounded.
- [ ] After landing: the plan steps around a conflicting entry defer, and one behind a failed entry logs a wait.

## Result

As planned. The three new tests in `scripts/queue-test262-batch.test.mjs` fail with the old rules.
What this does not change: the other checks (`ci.yml`) still run behind a failed entry.
