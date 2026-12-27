---
id: 9931
title: "The middle end frees the older versions of the functions while it runs"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: codegen
goal: performance
related: [8538, 9375, 9544]
assignee: "ttraenkler/claude-large-bundles"
---

# #9931 — The middle end frees the older versions of the functions while it runs

## Problem

Bundles of a megabyte take several GB to compile. Measured on 2026-12-27 on `52480f737` with a bundle of 618 KB, live
heap after a full collection at each step: 712 MB when the middle end starts, 2,333 MB when it ends, 991 MB once it has
returned. So more than half of the peak is garbage in all but name.

A pass answers a new function where it changes one. Two things kept the replaced ones:

- `optimizePreparedIrProgramIr` was one function with a constant for the list of each stage. Every list lived until the
  end.
- `finished`, the functions with nothing left to clean up, was a `Set`. It kept each version it had ever seen.

## Implementation Plan

- `src/ir/prepared-program/program-middleend-ir.ts`: the stages become functions that share one list. A stage puts its
  functions in the place of those it got (`replaceFunctions`, `replaceEach`), so nothing refers to the old ones. What the
  stages know beside the functions is one record, `Pipeline`. Order and arguments of the passes stay as they are.
- `finished` in `src/ir/passes/clean-up.ts` and `src/ir/function-objects/function-stage.ts` becomes a `WeakSet`. It is
  only asked and added to.
- `src/ir/analysis/reentry.ts` reads at once what each function calls. It kept all functions to read them later.

Acceptance: the same bytes for the bundle, Acorn and the proving programs; a clearly lower peak; no function over its
budget, and `optimizePreparedIrProgramIr` shorter than before.

## Result

Measured on 2026-12-27 on `69bdfd201`, the bundle of 618 KB, Node 24, alone on 4 cores.

| | main | this change |
| --- | --- | --- |
| live heap at the end of the middle end (main at `52480f737`) | 2,333 MB | 1,663 MB |
| most memory the process had | 6.9 GB | 5.2 GB |
| time, one run each | 217 s | 207 s |

The same bytes for the bundle, Acorn and the 805 proving programs.

## Not done here

- `ProgramRanges` still keeps the functions it was made from, with their ranges and who writes to which place, though
  only the places are asked after the narrowing. `ProgramZeros` keeps the rewritten ones it is asked about, too. #9925
  works on the narrowing.
- The callers keep the program they handed in until the middle end returns.
- The IR stays while the Wasm bodies are written, which is the next peak (1,650 MB).
