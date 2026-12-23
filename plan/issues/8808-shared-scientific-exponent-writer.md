---
id: 8808
title: "Native runtime: one scientific-exponent writer and one string scan for the number text bodies"
status: backlog
created: 2026-12-23
updated: 2026-12-23
priority: low
horizon: s
feasibility: easy
task_type: refactor
area: runtime
sprint: Backlog
goal: ir-full-coverage
---

# One `e±k` writer and one string scan for the number text bodies

## Problem

Three native bodies write a decimal exponent `e±k` with their own instructions: `writeScientific` in
`src/runtime/wasmgc/values/number-exact-decimal-body.ts`, the scientific branch of
`src/runtime/wasmgc/values/number-ryu-to-buffer.ts`, and `exponentDigits` in
`src/runtime/wasmgc/values/number-shortest-exponential-body.ts` (#8803). The last also opens its input with the same
flatten-and-bounds prelude as `stringScan` in `escape-bodies.ts`.

#8803 did not fold them because open PRs rewrite those files: #8460 (neutral object operations) changes the exact and
Ryū bodies, and #8648 moves `stringScan` into `string-scan.ts`.

## Implementation Plan

After #8460 and #8648 land: one exported `exponentSuffix(put, exponentLocal)` beside the shared emit idioms, used by
the three bodies; `buildNumberShortestExponentialBody` built on `stringScan`. Acceptance: the emitted Wasm of the
legacy and Prepared number programs is byte-identical or smaller, and the scoped number tests pass.
