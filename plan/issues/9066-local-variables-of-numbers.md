---
id: 9066
title: "Prepared path: a local variable of unknown type holds its number without a box"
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
related: [9044, 9048, 8881]
---

# #9066: local variables of numbers

## Problem

#9048 takes a number through a chain of operations without a box. A local variable ends the chain: `r = r * k + i` with
operands of unknown type writes a box, and the next read of `r` tests it and unboxes it. Code that C compiles to (Octane's
mandreel) consists of such assignments.

## Implementation Plan

- An assignment gets a boxed number, and a number test, an unbox or a copy reads the variable: it becomes three slots, a
  number, whether there is one, and any other value. A copy from one such variable to another keeps the parts; a variable
  that is out takes those with it that it is copied from.
- An argument of a call or a `return` needs the box. The variable is split all the same if that makes fewer boxes than its
  assignments make now, with a loop counted as eight passes and an arm of an `if` as half a run. A use where a number test failed costs nothing.
- A variable and an `if` with a boxed number in one arm (#9048) are the same thing, a value in parts. So
  `split-number-joins.ts` becomes `split-numbers.ts`, one class that keeps the parts of a value and rewrites its readers.
- What it needs to know is analysis: `src/ir/analysis/tested-numbers.ts` (who reads a value only behind a number test and
  what the other readers cost, taken out of the pass) and `src/ir/analysis/number-homes.ts` (the joins and variables with a number in them). The instructions
  that make and join the parts are `src/ir/passes/number-parts.ts`.
- `isPlainCarrier` and `endsInLabeledExit` go from a pass to `src/ir/core/node-questions.ts`, where the analysis can ask too.

Out: a variable that a closure, a generator frame or `arguments` holds is no slot, and one that another instruction names
(`for-of`, `catch`) stays whole.

Acceptance: no test verdict changes, loops over local variables of any values answer what node answers, no Octane program gets
slower.

## Result

Milliseconds per run, node 22 on a shared cloud machine, least of 12 runs, three rounds in turns, before is PR 8900 with main:

| Program | Before | After |
| --- | ---: | ---: |
| a loop with `t = r; r = t * 1.0001 + i` (2 million passes) | 28, 28, 29 | 6, 6, 5 |
| navier-stokes | 66, 59, 57 | 59, 54, 53 |
| raytrace | 66, 65, 62 | 65, 62, 65 |

richards and deltablue stay the same. Splitting the variables that a call or `return` gets too was the second step, measured
against the first on the same main: crypto 70 and 71 to 66 and 68 ms, the loop 15 to 5, the others the same, and mandreel
(with the elements of typed arrays read as numbers at the site, #9058, not on main yet) 1,690 to 1,540 ms. Modules grow by up
to 1.1 % in that step (crypto), mandreel's from 18.2 to 19.9 MB.

## Review

An agent with fresh context found no wrong result in 135 random functions with 81 argument pairs each, on both backends.
Fixed after it: an arm that did something besides, with the box made in front of the `if`, lost it (only reachable in IR
written by hand); two loops made the pass quadratic (a chain of 4,000 copies took 10 s, now 25 ms); the slots that other
instructions name come from `stateSlotsOf`; and most functions of the test held no variable that the pass splits. After the
fixes another 420 random functions agree with node. A test262 sample of 500 files on the IR path: 468 pass, the other 32 fail
on main too.

A second review, of the variables that a call gets too: again no wrong result (240 random and 14 written functions, both
backends), but a variable written only in an arm made its boxes at the reads, up to 3.2 times slower. Arms now count half and
a tie leaves the variable whole; the reviewer's six loops take what they took before the change, or up to 8 % less.
