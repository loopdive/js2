---
id: 9048
title: "Prepared path: a number goes through a chain of operations without a box"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
related: [8036, 8536, 8881, 9044]
---

# #9048: numbers through a chain of operations

## Problem

`a[i] + a[j] + 1` with elements of unknown type asks at each `+` whether both operands are numbers. If they are, it adds
them and boxes the sum, because the other arm answers any value. The next `+` tests that box for a number and unboxes it.
For a number that is no small integer each box is an allocation, one for every operation of a loop like those of
navier-stokes.

## Implementation Plan

- `src/ir/passes/project-truth.ts` (#8036) moves a truth test into the arms of an `if` whose value is only tested. The unbox
  has the same properties, so the pass takes the conversion as a parameter and is called `project-conversion.ts`.
- New pass `src/ir/passes/split-number-joins.ts`, next to it: an `if` with a boxed number in one arm, whose value a number
  test or an unbox reads, becomes two with its condition, one for the number and one for the other value. The test then
  asks the condition first. Every other use must stand where the test failed, and in the same run of a loop as the join. It
  gets the box back there.
- An `if` whose value is used without a test keeps its box.
- Both run in the first round of the middle end, for the native number carrier, in front of the box forwarding.

Acceptance: no test verdict changes, chains of operations on any values answer what node answers, navier-stokes is faster.

## Result

Milliseconds per run, node 22 on a shared cloud machine, least of 12 runs, three rounds in turns, both builds with #9044:

| Program | Before | With the unbox projected | With joins split |
| --- | ---: | ---: | ---: |
| navier-stokes | 95 to 110 | 73 to 81 | 60 to 63 |
| typed array loop | 62 to 63 | 59 to 61 | 55 to 58 |
| raytrace | 63 to 69 | 63 to 65 | 62 to 63 |
| crypto | 198 to 218 | 207 to 228 | 203 to 226 |

These modules grow by 0.2 to 0.4 %, a program that is one long sum of unknown values by 12 to 16 %.

Both changes (#9044, #9048) together against main 0339183a1d, without the open changes to member access: navier-stokes 106 to
110 ms before, 74 to 75 after; crypto 218 to 219 and 210 to 226; raytrace 62 to 85 and 62 to 63.

## Review

An agent with fresh context found no wrong result in about 7,000 calls on both backends (labels, `try`, generators, closures,
-0, NaN, BigInt, Symbol). Fixed after it: a value that a loop uses where the other operand failed the test was boxed in every
pass, the new instructions had no source location, and the four passes of this family had each their own walk.
