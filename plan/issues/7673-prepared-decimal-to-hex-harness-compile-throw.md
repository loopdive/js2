---
id: 7673
title: "Prepared IR path: compile() throws on harness/decimalToHexString.js (charAt delegation produced no value)"
status: ready
sprint: current
created: 2026-11-29
updated: 2026-11-29
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
goal: ir-full-coverage
depends_on: []
related: [7354]
---

# #7673 — compile exception on `harness/decimalToHexString.js`

## Problem
Compiling any test that includes test262's `harness/decimalToHexString.js` on the Prepared path throws out of `compile()`:
`IrProgramDriverInvariantError: charAt delegation produced no value`. Hard rule: never an exception out of `compile()` — refuse instead. 2 ES5 files include this harness file. Found by the ES5 measurement of 2026-11-29 (main 4726d385).

## Acceptance
- No exception out of `compile()` for this harness file: it compiles and answers as node, or refuses with a reason.
- Find why the `charAt` delegation can produce no value (which receiver / argument shape) and fix the cause, not the symptom; if the shape cannot be lowered yet, the selector must refuse it before the driver runs.
