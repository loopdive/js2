---
id: 10233
title: "The js2 command analyzes the types of a program once instead of three times"
status: done
sprint: current
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: high
horizon: s
feasibility: easy
reasoning_effort: high
task_type: performance
area: checker
goal: performance
parent: 9375
related: [9375, 9554, 9782, 9876, 10065]
assignee: "ttraenkler/claude-threads"
---

# #10233 — One type analysis for each build of the js2 command

## Problem

Measured on main 065101d8e, 2026-12-28, Node 24, 4 cores: `js2 acorn.js` (Acorn 8.15, 231 KB) takes 32 to 34 s. A
profile shows the object flow, which finds the types, three times:

| Asked by                                                                                       | Seconds |
| ---------------------------------------------------------------------------------------------- | ------- |
| `programExports`: is the other side of `conf === void 0` a number?                             | 3.0     |
| `programTypes`: layouts of objects, and which functions keep their texts                       | 2.9     |
| `flowOver`: the types of values, over the file alone, as no object of Acorn can have a layout | 2.2     |

The first question needs no analysis, because `void 0` shows its type. The third one repeats the second: #9902 lets the
analysis of the whole program go on where layouts turn out to be impossible, but `flowOver` still dropped its types.

## Implementation Plan

- `src/checker/value-types.ts`: `ofExpression` answers for literals and `void` without the flow. It shares the table of
  `declared-value-types.ts` (`literalType`).
- `src/compiler/prepared-source-analysis.ts`: `flowOver` takes the types of the whole program whenever that analysis ran
  to its end, except for a module of which it knows less than the flow over the file alone (`knowsLessOf`): one that hands
  out variables (#9782), or one whose names count as open only because another module has `eval`, `with` or `caller`.

Acceptance: the same bytes for Acorn and the 805 programs of `scripts/prepared-byte-identity.mts`; one flow for a module
like Acorn (a test counts the runs); no new module and no second way to ask for types.

## Result

- `js2 acorn.js`, base and change in turns, two runs each: 32.1 and 33.3 s before, 29.2 and 29.2 s after.
- Again after the merge with main 4be05683a, which has PR 9998: 35.8 and 34.6 s before, 28.8 and 29.1 s after, and the
  same bytes for Acorn and the 805 programs.
- The bytes are the same: the command's module for Acorn, and the 805 programs. Those 805 are too small to reach the
  changed branch of `flowOver`; it needs more than 4,000 characters of functions. Programs of three modules with marked
  and with Acorn, one of them with the word `caller`, are the same as well. With ufo the module is 201 bytes smaller.
- `tests/issue-10233-one-analysis-per-program.test.ts` counts the runs of the flow and fails on main (two instead of
  one). It also checks that a module keeps its types beside one with `caller`: without that exception marked's module was
  37 % larger (found in review).

### Repair on the same day: texts ask the flow again

With this change main could not build its package any more: `pnpm run build:compiled-libraries` ended at the library of
Node's modules for commands with `assignment to "msg" (f64) got dynamic`. In a function that no code calls the flow knows
nothing, so a variable without a start value and the sum that it takes were both unknown and fitted. Since literals showed
their type, the texts in such a sum were known, but not the variable, which stayed a number.

- `src/checker/value-types.ts`: only numbers and `void` answer without the flow. That is what `code === 32` and
  `conf === void 0` need, so there is still one flow for a module like Acorn.
- The test file has such a function; it fails without the repair.

### Threads for one build, measured on the same day

The question behind this issue was how to build one program on several threads. The final Wasm steps are the largest
part that could be divided by function. Of their time only about 1.3 s of a build divides, so four threads without any
cost would save about 1 s. In a trial with real worker threads, handing over the code and starting with cold functions
cost more than that: sharing locals and encoding took 0.14 to 0.16 s on one thread, 0.19 s on two and 0.25 to 0.26 s on
four. So the final steps stay on one thread. `wasm-opt` already uses all cores (13.5 s on one, 4.8 s on four).
