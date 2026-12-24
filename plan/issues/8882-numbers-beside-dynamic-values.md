---
id: 8882
title: "Prepared path: a Number computed in an untyped variable stays beside its dynamic value"
status: in-progress
sprint: current
created: 2026-12-23
updated: 2026-12-24
assignee: ttraenkler/claude-octane
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
depends_on: [8881]
related: [8757, 8881, 8891, 8946, 8954]
---

# #8882 — A Number beside its dynamic value

A variable of no known type holds the dynamic value, so `s = s + i * step` boxes each result and the next operator tests and
unboxes it. In `am3` of Octane's crypto that is four variables per step of the loop.

## Implementation Plan

| Module | Change |
|---|---|
| `src/ir/analysis/number-homes.ts` (new) | pure: which slots and results of an `if` gain by holding three parts, namely whether they hold a Number, that Number, and any other value. They gain where a boxed Number is stored, an operator asks for one, and the box is needed elsewhere no more often |
| `src/ir/passes/split-boxed-numbers.ts` (new) | splits those homes, answers a test whose answer is known, and makes a box only where the dynamic value itself is needed |
| `program-middleend-ir.ts` | runs it after `forwardBoxedNumbers`, before the hygiene round, so `narrowIntegers` (#8891) sees the f64 |

A function with several blocks, one that suspends, and slots that another instruction keeps its own state in stay as they are.

**Acceptance:** node's answers where a variable changes its kind in loops, branches, handlers and closures; no box in a loop
that only computes; no program slower to compile by more than the noise; Acorn not slower.

## State (2026-12-24)

The pass works on main 685d94bc61. Crypto, richards and deltablue run with it. With #8881 it takes crypto, on top of #8946, from
86.4 to 65.7 ms of CPU time per run (best of 3, load about 45).

Still to do: compile time, Acorn, and a review with fresh context.
