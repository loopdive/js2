---
id: 11096
title: "A loop that stores an element in an `if` tests its arrays in every pass"
status: done
created: 2027-01-02
completed: 2027-01-02
priority: high
feasibility: easy
reasoning_effort: low
task_type: performance
area: ir
language_feature: arrays
goal: performance
related: [10111, 11006, 11090]
---
# #11096 — Stores in the arms of a branch

    for (let j = 0; j < n; j++) if (d[i][k] + d[k][j] < d[i][j]) d[i][j] = d[i][k] + d[k][j];

The copy of a loop for its usual turns (#10111) can give a turn up at each test as if it had not begun, so its stores wait
behind the last test. A store inside an `if` could not wait, and the loop got no copy.

## Implementation Plan

In `src/ir/analysis/work-behind-tests.ts`: what an arm stores may stay in its place if no test of the turn comes after it,
neither in that arm nor behind the branch. Then the turn can no longer be given up once it has stored something. The other
arm has not run, so it may have tests of its own. The pass that makes the copy does not change.

`someInstr` moves to `core/node-questions.ts`, where three other modules use it for what they had written out.

Requirements:

- shortest paths are as fast as in V8;
- a store in an arm in front of a test still refuses the copy;
- random programs that get such a copy answer what Node does, on both backends;
- the middle layer does not grow.

## Result
