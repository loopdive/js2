---
id: 8055
title: "Prepared: `String.prototype.repeat`"
status: ready
created: 2026-12-16
updated: 2026-12-16
priority: medium
horizon: s
feasibility: medium
task_type: feature
area: compiler
sprint: current
goal: ir-full-coverage
parent: 8046
---

# `.repeat` on the Prepared path

## Problem (measured)

Measured 2026-12-16 on main `90928f3`, `benchmarks/suites` on standalone, in both the TS form and the JS form:
`string/concat-long`, `string/indexOf` and `string/includes` abort their `run` with
`ir/from-ast: method call .repeat(...) on string not in slice 4`.

## Implementation Plan

To be written by the owning lane. Put it next to the existing string methods (`src/ir/string-method-surface.ts`).
Follow §22.1.3.18:

- `ToIntegerOrInfinity(count)`;
- a RangeError for a negative count or `+Infinity`;
- an empty string for count 0.

Acceptance: the three benchmarks return the JS reference value; test262 `built-ins/String/prototype/repeat` passes
on the IR path wherever it passes today.
