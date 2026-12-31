---
id: 10736
title: "Octane's EarleyBoyer gets structs and direct calls"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: eval
goal: performance
sprint: current
related: [10182, 8948, 9117, 9454]
assignee: "ttraenkler/claude-octane"
---

# Octane's EarleyBoyer gets structs and direct calls

## Problem

EarleyBoyer took about 100 ms per run, V8 5 to 7 ms (2026-12-31, main with #10702). Two proofs failed for all of it.

1. **No constructor had a struct.** The program has one direct `eval`, in a library function that nothing calls. #10182
   leaves such code out of the analysis. But another store of that library could replace the global `eval`, so the
   compiler tests the callee at that call and reads the realm's function first: `const __js2wasm_inlined_eval = eval;`
   at the start of the program. That line named `eval` in code that runs, so everything counted as open.
2. **No call by a name was direct.** The functions are stored in `var`s that stand without a value before
   (`var f; { f = function … }`), so a call finds undefined or the one function. Direct calls needed the function alone.

## Implementation Plan

- `src/ir/eval/captured-eval.ts` (new, small) has the name, the capture and two questions about them, taken out of
  `guarded-eval-call.ts`. `functionsWithDynamicCode` leaves out the read of the capture, and counts the places that use
  it for more than a comparison instead.
- `steadyCall` in `sealed-invocations.ts` takes a place that is empty before the one store. It reuses `lacksMethod:
  "until stored"`, which #9454 made for methods, with its order of evaluation: the callee first, the error last.
- Quality: no second form of a guarded call, one check for `call` and `apply` before the store.
- Acceptance: `sc_Pair` gets a struct; the calls between Boyer's functions are direct; a program in which the function
  with `eval` runs keeps the general path; no other Octane program gets slower.

## Result

RESULT
