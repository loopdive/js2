---
id: 9308
title: "Queue groups of more than five entries share one test262 run"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: critical
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: ci
area: ci
goal: dev-velocity
related: [8975, 9068]
---

# #9308: queue groups of more than five entries share one test262 run

## Problem

On 2026-12-25 from 01:00Z to 05:00Z, 116 PRs were opened and 42 landed. Measured from the `merge_group` runs and their
jobs in that time:

- The queue builds four entries and lands them together. Undisturbed, that takes 13 to 16 minutes, nearly all of it the
  shared test262 run. So it lands 16 to 18 PRs an hour at best.
- While a full test262 run of main took 40 to 90 of about 120 runners, the same group took 26 minutes (01:42Z, 03:45Z).
- A PR that failed cost the group behind it 5 to 18 minutes (8902, 8944, 8905, 9012).

More entries per group would raise the first limit, but `scripts/lib/queue-share.mjs` lets at most five share a run, whatever
the ruleset says. The entries behind the fifth would each start 80 shards of their own.

## Implementation Plan

- `scripts/lib/queue-share.mjs`: remove the constant `MAX_ENTRIES`. A chain is as long as the ruleset's
  `max_entries_to_merge`, which the function already reads.
- `scripts/queue-test262-batch.test.mjs`: the minute-by-minute model takes both limits from `depth`; cases with a depth of 8.
- `docs/ci-policy.md`: which two settings belong together.

No check is dropped: the last entry of a group contains all the others, and its run measures them together, as before.

## Acceptance criteria

- [x] With a depth of 8, 16 PRs land with two test262 runs, never two at once.
- [x] With today's setting (4 and 5) nothing changes.
- [ ] After the ruleset is raised to 8: groups of eight land with one run.

## Result

As planned. Two cases fail with the old constant. The model, with 60 PRs, a 15-minute run, 2 % of PRs that lose a test and 6 %
that fail another check (20 random orders):

| Entries built | PRs landed per hour | test262 runs |
|---|---|---|
| 4 | 11.4 | 21.6 |
| 5 | 13.4 | 18.8 |
| 8 | 17.8 | 15.2 |

It leaves out that eight entries also start twice the CI jobs of `ci.yml` at once, about 110 instead of 57.

The ruleset change itself is Thomas's: `max_entries_to_build` 8 and `max_entries_to_merge` 8, only after this has landed.
