---
id: 9820
title: "Analyses of the middle end answer once per function"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: codegen
goal: performance
parent: 9375
related: [9375, 9391, 9797, 8538]
assignee: "ttraenkler/claude-incremental-rebuild"
---

# #9820 — Analyses of the middle end answer once per function

A child of [9375](9375-rebuild-only-what-changed.md), step 3.

## Problem

Measured on 2026-12-26 for Acorn on `421c1e746`: the middle end takes about 5 s of 25 s, no step more than 1 s. Most
steps change few of the 499 functions (reading flat strings 17, folding into arms 44, splitting tested values 94,
narrowing 52, widening 8), but each works out the same facts about every function again. Over the whole build, answers
that had been given before for the same function object cost:

| Question                        | Repeated | Cost   |
| ------------------------------- | -------- | ------ |
| `slotSsaOf`                     | 1,892    | 315 ms |
| `irValueTypes`                  | 4,125    | 186 ms |
| `usesOf`                        | 1,790    | 123 ms |
| `definitionsOf`                 | 2,938    | 84 ms  |

Widening looks at every function for 0.5 s and changes 8.

## Implementation Plan

- New module `src/ir/analysis/function-answers.ts`: `rememberedByFunction(answer)` keeps an answer beside the function
  object (`WeakMap`), as `dominanceOf` did for itself. A pass that changes a function answers a new object, so there is
  nothing to invalidate. With the checks of `prepared-validation.ts` on, it refuses a function whose instructions or
  terminators are others, or in another order, than at the first question.
- `dominanceOf` keeps its own map: the verifier asks it about functions that are broken on purpose.
- `definitionsOf`, `irValueTypes`, `usesOf` and `slotSsaOf` use it. The slot view with the tests of the branches is
  remembered beside the ranges, which alone ask for it. `passedOnBy` leaves out a word result, so `usesOf` takes the
  function alone.
- `valueDefinitions` was a second `definitionsOf`: it goes away. The cache that #9797 gave `definitionsOf` meanwhile
  becomes the shared helper.
- `mayHoldWideValues` says from `functionContents` whether a function has any f64 that could be an i64;
  `widenIntegers` leaves the others alone.

### Acceptance

- The 805 programs of `scripts/prepared-byte-identity.mts` and Acorn have the same bytes as before.
- The middle end is faster in a fresh build too.
- Code quality: one helper remembers for the analyses that use it, one function lists the definitions.

## Result

2026-12-26, against `108535604`, which has #9797:

- 805 of 805 programs give the same output with the self-checks on, and Acorn has the same bytes.
- The middle end of Acorn, eight builds of each version taken in turns on 4 cores, median: 6.2 s before, 5.2 s after. The
  whole build: 29.2 s before, 27.8 s after, but it scatters by 5 s in both versions. The peak of the process stays at
  1.65 GB.
- Before #9797 landed, on `421c1e746`:
  596 of 998 questions of the widening (two builds of Acorn) end at once.

### Not covered

- The rest of the middle end is flat: after this the clean-up rounds take about 0.8 s, the ranges of the program 0.6 s,
  the parameter guesses 0.4 s. `cleanUp` already knows which functions are finished.
- `useCountsOf` answers a map that some passes write to, and repeats cost 38 ms only.
