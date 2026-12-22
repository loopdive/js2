---
id: 8545
title: "auto-park puts hold on PRs that only stood behind a red queue entry"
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
goal: ci-hardening
related: [2547, 3914, 7563, 8465]
---

# #8545: auto-park blames PRs that only stood behind a red queue entry

## Problem

The queue builds the second entry on top of the first (`main+A`, `main+A+B`). When A breaks a check, B's run is red
too. `scripts/auto-park-merge-group-failure.mjs` checks whether the run's base is on main only when the run was
cancelled. When it failed, B gets `hold`, and `auto-enqueue` never looks at B again until somebody removes the label.

Measured on 2026-12-22, 16:48 to 17:13 UTC, from the job logs and the compare API: #8485 added
`src/runtime/wasmgc/values/ordered-own-keys.ts` without a row in `scripts/compiler-boundaries.json`. The runs of
#8478 (51119717535), #8399 (51117783893), #8495 (51118204126), #8450 (51118685220) and #8492 (51117242586) failed, and
each had another queue entry as its base (`compare/<base>...main` is `behind`). #8399, #8450, #8478 and #8492 do not
touch the files the checks named. All were parked.

A second error in the same script, found in the dry run of 51119226319 (#8485): the members of a group are read from
the subjects of all commits in the range, also from lines ending in `(#N)`. In the PR's own commits N is an issue id.
"… large key sets (#8469)" therefore named the unrelated PR #8469 for parking.

## Implementation Plan

- `baseLanded(comparison)` holds the rule, and both paths (failed and cancelled run) ask it before parking.
- A run on an unlanded base parks nobody. The PR stays eligible. If it is broken itself, its next run on a landed base
  fails and parks it, so the endless loop of #2547 stays closed. Cost: at most the runs until it is first in the queue.
- `prNumbersFromCommitSubjects` takes the merge commits when there are any, and `(#N)` only without them (squash method).
  The compare query returns subjects, not whole messages.
- No other rule changes: infra failures, runner kills and batched groups are classified as before.

Acceptance: the self-check covers all four compare states; the runs above are not parked in a dry run, and a run on a
landed base still is.

## Result

As planned. Dry runs against the recorded runs are listed in the PR.
