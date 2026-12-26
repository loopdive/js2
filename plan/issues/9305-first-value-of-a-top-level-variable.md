---
id: 9305
title: "A let or const of the module counts as maybe 0 for the ranges of integers"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: arithmetic
goal: ir-full-coverage
sprint: current
related: [8891, 9224, 9277]
---

# #9305 — the first value of a `let` or `const` of the module

## Problem

```js
const HALF = 505;
const WHOLE = HALF * 2 - 1;
// …
h = (h * 31 + x) % WHOLE;
```

A global holds 0 until its first write, so the ranges say that `WHOLE` is an integer from 0 to 1009. A divisor that can be 0 needs the general
remainder, whose result has no range, and everything computed from it stays an f64. But no program ever sees that 0: a read of a `let` or
`const` in front of its first write throws.

## Implementation Plan

1. `src/ir/analysis/number-places.ts`, `globalsReadOnceWritten`: the globals that have a flag for that test. The flag has a binding of its own,
   paired with the value by its ID, so nothing new is recorded. The functions for these IDs move from `abi-bindings.ts`, which the analyses may
   not import, to `src/ir/core/module-binding-ids.ts`.
2. `src/ir/analysis/program-ranges.ts`: such a global starts with nothing, as a parameter does, and holds what is written to it.
   The storage of a `var` keeps its 0.
3. `src/ir/analysis/operator-ranges.ts`: `i32.eqz` answers what a comparison with 0 does. A remainder by a variable asks for the one quotient that
   does not fit an i64, behind an `i32.eqz`, and so stayed undecided.
4. `src/ir/analysis/value-ranges.ts`: an `if` whose condition has not been reached yet has no range yet. A global that starts with nothing is
   read before anything is known of it, and the arm that never runs (`__fmod`) then stayed in the range for good.

Acceptance: a remainder by such a variable is an `i32.rem_s`; one by a variable that can become 0, or by a `var`, answers as before; a read in
front of the first write still throws; no second way to find the flag of a binding.

## Result

198 programs of the public benchmark set, WasmGC, best of three interleaved runs, 2026-12-25: 40 programs compile to other code. Of these
distance-stereo-reproject went from 2.32 to 0.98 ms, reservoir-network from 2.54 to 1.54 ms and gate-local-time-resolve from 0.81 to 0.71 ms. The
others are as fast as before (none more than 1 % slower). All answers are right.
