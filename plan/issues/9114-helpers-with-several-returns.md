---
id: 9114
title: "Prepared path: callers take over a small function with several returns, and its numbers get no box"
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
related: [9044, 9048, 9066, 9106]
---

# #9114: small functions with several returns

## Problem

Code that C compiles to (Octane's mandreel) reads an unsigned number through a helper, 734 times:
`function uint(value) { if (value >= 0) return value; return 4294967296 + value; }`. `inline-small.ts` takes over functions
of a single block only, so each call boxes its argument, and the boxes of the two hottest functions' calls are three quarters
of all boxes of the program. Taken over, `value >= 0 ? value : …` still boxes a number that a local variable holds without one
(#9066): the `if` hands the variable's value on as a value of its own.

## Implementation Plan

- `src/ir/passes/join-returns.ts`, before the number passes: a small function whose blocks are a tree of branches that all end
  in a `return` gets one block with an `if` that has a value.
- `inline-small.ts` counts neither a boxed constant nor the call for any other value in the arm where a number test failed:
  the size of `value + 1` for a value of unknown type is that of an addition. The caller's size budget counts both.
- `src/ir/passes/joins-in-slots.ts`, for a caller that took something over: an `if` that hands on a value in parts becomes a
  variable that both arms assign, where `split-numbers.ts` will split it. Then the number passes run once more on the caller.

Acceptance: no answer changes; the calls of `uint` make no box; the modules of the other Octane programs keep their size.

## Result

## Review
