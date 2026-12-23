---
id: 8730
title: "Prepared IR path: the middle end repeats passes and verification on unchanged functions"
status: done
assignee: ttraenkler/native-async-callable-lookup
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
related: [7354, 7809, 8351, 8394, 8727, 8728]
---

# #8730: the middle end repeats passes and verification on unchanged functions

## Problem

`optimizePreparedIrProgramIr` cleans up and verifies every function three times: at the start, after inlining and at the
end. Most functions do not change between these rounds. Each later round still runs constant folding, dead code removal
and control-flow simplification on them, finds nothing, and the middle one verifies them again.

Measured 2026-12-23 on main a8997cdcec with PRs 8620, 8646 and 8571 merged, Node 25.9.0: the two later rounds take 5.4 %
of the CPU profile of `built-ins/TypedArray/prototype/reverse/name.js`.

## Implementation Plan

Only `src/ir/prepared-program/program-middleend-ir.ts`:

- `runHygienePassesIr` puts a function that no pass changes any more into a set, and returns a function of that set at
  once. The passes return the same object when they change nothing, so identity is enough. The set lives as long as one
  run of the middle end.
- A round stops after ten iterations, finished or not. An unfinished function is not in the set, so its next round goes on
  as before. Control-flow simplification merges one block per iteration, so a long function can reach that limit.
- After inlining, a function is verified only if inlining or its clean-up changed it. The verification at the end still
  covers every function.

PR 8400 merges cleanly with this. PR 8464 adds a helper right below the changed `hygiene` line; both sides stay. A pass they add returns a new object when it changes a
function, so the function is cleaned up and verified again.

**Quality criterion:** no new module, no flag; one set and one comparison.

**Correctness criterion:** identical bytes; an unfinished function goes on; a function changed by inlining is verified.

## Result

User CPU of one compile, one process per compile, median of four alternating rounds, 2026-12-23, Node 25.9.0, main
0ed08579e9, self-checks off as in production:

| Program                                     |  before |   after |
| ------------------------------------------- | ------: | ------: |
| `TypedArray/prototype/reverse/name.js`      | 17.32 s | 16.63 s |
| `Promise/any/iter-returns-symbol-reject.js` |  3.71 s |  3.62 s |
| a generator that reads a `Uint8Array`       |  6.30 s |  6.11 s |

The output is identical before and after for every fifth of the 805 shared proving programs (161; 148 compile, 13 stop with
the same message), five TypedArray files, six Promise files, three small generator and TypedArray programs, and four async
files that main refuses with the same message.

`tests/issue-3518-typed-middleend-controls.test.ts` pinned the number of rounds and verifications; four cases now expect
the lower number. A new case has fifteen blocks in a row, more than one round can merge, and expects a single block at the
end. Another expects the verification after inlining when inlining changed the function.
