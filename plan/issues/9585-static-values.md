---
id: 9585
title: "A call with constant operands and a const of a computed number are computed while compiling"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
complexity: M
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: arithmetic
goal: performance
sprint: current
related: [9024, 9059, 9099, 9305, 8495]
---

# #9585 — values known while compiling

## Problem

The compiler folds operators on constants and runs the start of a program while compiling (#9024, #9059). Measured on main
391de9730, 2026-12-25, standalone, final IR: these were still computed at run time.

| Source | Left at run time |
|---|---|
| `const DAY = 24 * 60 * 60;` … `DAY * 7` | a read of the global and the product |
| `Math.sqrt(16)`, `Math.floor(3.7)`, `Math.max(1, 5)`, `2 ** 10`, `17 % 5` | the operation |
| `factorial(10)`, `fib(20)` | the call with its loop or recursion |

## Implementation Plan

| Module | Change |
|---|---|
| `src/ir/analysis/operator-results.ts` | new, moved out of `passes/constant-fold.ts`: what an operator answers for constants. Adds the missing operators, `%` and the members of `Math` that the specification leaves no choice |
| `src/ir/analysis/evaluate-function.ts` | new: runs a function of the IR for constant operands. It knows only instructions that compute, and gives up at the first other one it reaches |
| `src/ir/passes/fold-program-constants.ts` | new: puts the answers in the place of calls and of reads of a `let` or `const` that only its initialization writes |
| `src/ir/passes/constant-fold.ts` | asks a function it is given for what only the whole program can tell |
| `src/ir/prepared-program/program-middleend-ir.ts` | runs the pass before inlining |

- One answer may take 50,000 instructions and a program 2 million, counted and not timed, so every machine makes the same module.
- `Math.sin`, `Math.pow` with other results than exact integers, and the like stay: the library's answer can differ in the last bit from that of the
  engine the compiler runs on.
- A read of a `let` or `const` in front of its initialization throws, so no code sees another value. A `var` can be read before, and stays.

Not covered: strings, objects and arrays made of constants inside functions; approximating members of `Math`.

Acceptance: folded programs return a constant; programs with effects, exceptions, long loops or variables written again answer as in Node on both
backends; no second table of operators.

## Result

Counted with a temporary counter in the pass, 2026-12-25, main 391de9730 with this change:

| Program | Calls answered | Constants of a `let` or `const` read | Calls tried | Time of the evaluator |
|---|---|---|---|---|
| Acorn 8, one file | 0 | 0 | 7,458 | 9 ms of a 15 s compile |
| marked, one file | 0 | 0 | 3,410 | 8 ms of 14 s |
| native messaging host (`examples/native-messaging`, Node process) | 0 | 37 | 157 | 1 ms of 1.5 s |

So large JavaScript libraries gain nothing: they were bundled with `var`, and no call passes only constants. Programs with named constants and
small numeric functions gain: a call such as `fib(20)` becomes its answer.

## Review

A review with fresh context compared hand-written and random programs with Node on both backends and found no wrong answer, but two errors of
the compiler: `1 ** 1e300` never finished compiling, and a deep recursion with much nesting overflowed the compiler's own stack, so a valid program
was refused. Exponents above 53 are left alone now, and the limit counts the nesting of instruction lists instead of calls. The limit per
program also started again in each round. Fixed as well: a comment without its function, a second test for suspended functions, a second table of
`Math` members, and writes in async states that the search for constants left out.
