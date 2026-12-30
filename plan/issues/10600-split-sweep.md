---
id: 10600
title: Bound the first test's compiler work in the array growth sweep
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: high
task_type: bugfix
area: tests
sprint: current
goal: correctness
related: [7164]
assignee: "ttraenkler/codex-astra-split-sweep"
---

## Problem

The merge group for PR 10330 reported one failing row, growWithinCapacity with self, and 619.3 seconds
in the marker leak file. PR 10325 reported the same row at 606.3 seconds. The gate records names only.
The first row waits for one build of the whole matrix with a 600-second limit. The regular reporter
does not distinguish a timeout from an output difference here. All 37 cases of the first setup passed
when built together locally.

## Implementation Plan

In tests/equivalence/issue-7164-marker-leaks.test.ts compile each setup's expressions together.
Keep the prelude, title order and individual Node comparisons. This also isolates the update-only
setups from ordinary length assignments in the other setups. Check every answer before and after the
split without changing the limit, the gate, or the baseline.

## Result

On 3700aada43 with Node 25.7 and one Vitest worker the 333 tests kept the same names in the same order
and all passed. Nine builds of 37 cases took 68.2 s in total with 8.84 s for the longest test. A trial
with three builds of 74, 185 and 74 cases took 68.5 s with 46.11 s for the longest. Use one per setup,
which also avoids grouping the two update forms together. The V8 lane measured 276.5 s on the unsplit
file on this main. The earlier unmerged 8551554493 passed all 333 in 23.94 s. These local runs were under
different loads. Investigate the compiler cost separately. CI confirmation is pending.
