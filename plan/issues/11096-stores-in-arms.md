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

Machine time in ms, smallest of 25 runs, one run on 2027-01-02, with #11090 in both columns:

| Program | WasmGC before | after | linear before | after |
| --- | --- | --- | --- | --- |
| shortest paths | 4.23 | 1.31 | 4.27 | 1.09 |
| always stores | 1.25 | 0.66 | 0.93 | 0.57 |
| rarely stores | 0.57 | 0.38 | 0.39 | 0.27 |
| histogram | 1.34 | 0.81 | 1.05 | 0.65 |
| stores in both arms | 1.15 | 0.56 | | |

- V8 needs 2.3 ms for a shortest-paths program of the same kind, for which WasmGC went from 6.7 to 1.7 ms.
- Cost: a loop that leaves its copy in the first turns does that work twice, as with #10111. With a fraction early in an
  array of otherwise whole numbers: 0.46 to 0.54 ms (up to 3 turns), 2.4 to 2.6 (8 turns), linear 1.66 to 1.76 (1,000).
- About 2,000 random functions answer what Node does on both backends. A 30 KB program with 40 such loops compiles in the
  same time and is 1 % larger.
