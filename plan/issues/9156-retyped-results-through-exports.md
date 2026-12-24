---
id: 9156
title: "IR path: an exported function that returns a retyped variable answers NaN to JavaScript"
status: done
completed: 2026-12-24
assignee: ttraenkler/claude-retyped-exports
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: compiler
language_feature: exports
goal: ir-full-coverage
sprint: current
parent: 8980
related: [8391, 8823, 8932, 9018]
---

# #9156 — retyped results through exports on the IR path

## Problem (measured 2026-12-24, main 9ac24ae03)

With `compile(source, { ir: true })`, on standalone and linear:

    export function f() { let y = 1; y = "one"; return y; }

Inside the program the value is right (#8391). JavaScript gets `NaN`, and `1` for a variable that became `true`. The
checker infers `number` for the function, so `takesOnlyNumbers` (`src/value-bridge-handles.ts`) exports it as a function
of numbers, whose entry applies `Number(...)` to the result.

## Implementation Plan

- `src/ir-option/result-types.ts` (new) answers whether an inferred number or Boolean result may be something else. It
  asks what may be of another type, by the shared least fixpoint, and follows variables, members and calls. A written
  result type is the function's interface and is not asked about (#9018 keeps it too).
- `programExports` marks such an export; `handleBridge` gives it the existing form that carries values, beside the number
  form. No new form of the bridge and no change in its JavaScript driver.
- Reused: `everyYieldedValue`, `yieldsOperandOrSum`, `leastFixpointOfQuestions`, `someReturnedValue`,
  `preparedOtherWrites`, `identifierWriteTag`. `expressionHasWidenedStaticType` (`src/codegen/strict-eq-stale-type.ts`)
  asks a similar question, but of the frozen emitter's slots, over a `CodegenContext`.
- `numberParameters` proves numbers by syntax alone. It knows neither members nor most built-ins, so many functions of
  numbers would get the bridge, which adds about 140 kB.

## Acceptance Criteria

- [x] Every form in `tests/issue-9156-retyped-export-results.test.ts` answers what node answers, on both targets.
- [x] A module whose exports only pass numbers has no export of the bridge, so its size and speed stay.
- [x] Code quality: one new module with one question, no second write enumeration, no new form of the bridge.

## Not covered

- A result written as `number` or `boolean` that is something else, and a call without `wrapCompiledExports`: a number.
- An array element that is missing or of another type than the array's others, and a member stored under a computed key:
  the checker is believed. Asking about missing elements would give `(i) => data[i]` the bridge.
- The ordinary path, see #8823.
