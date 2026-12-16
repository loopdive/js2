---
id: 8056
title: "Prepared: `js.closure.call` in a program that creates no function value"
status: ready
created: 2026-12-16
updated: 2026-12-16
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bug
area: compiler
sprint: current
goal: ir-full-coverage
parent: 8046
related: [7354]
---

# A callback call with no function-object support

## Problem (measured)

Measured 2026-12-16 on main `90928f3`, `benchmarks/suites` as type-stripped JS on standalone:

- `array/reverse` and `string/startsWith-endsWith` abort `run`.
- With the #8049 experiment, `mixed/text-search` aborts too.

The abort detail, as captured (cut at 140 characters by the probe):
`dynamic operation js.closure.call:N in a program that creates no function value has no Pre…`. The bodies call a
callback, or a method that takes one, but the program's preparation decided it creates no function values.

## Implementation Plan

To be written by the owning lane. First capture the full detail and a reduced repro. Then decide whether the
program's "creates function values" answer misses an arrow or function expression it should count, or whether the
call site should lower without function objects. Refuse at select if neither holds; never abort at run time.

Acceptance: the two benchmarks return the JS reference value, with a reduced regression test.
