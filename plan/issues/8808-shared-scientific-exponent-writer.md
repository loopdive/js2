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
Ryū bodies, and #8648 moves `stringScan` into `string-scan.ts`. #8460 is a large refactor (about 170 `values/`
files) and is behind main, so the plan keeps the two steps apart.

## Implementation Plan

Two independent steps, so the string-scan move does not wait on #8460:

1. **After #8648 lands** (independent of #8460): build `buildNumberShortestExponentialBody` on `stringScan` from
   `string-scan.ts` and drop its copied frame, prelude, `put`, loop and answer, and its copy of the scan bindings
   interface (`ShortestExponentialBindings` becomes `StringScanBindings`). Only
   `number-shortest-exponential-body.ts` changes.
2. **After #8460 lands, or inside #8460 if that lane agrees**: one exported `exponentSuffix(put, exponentLocal)`
   beside the shared emit idioms, used by `writeScientific`, the Ryū scientific branch and `exponentDigits`.

Acceptance for each step: the emitted Wasm of the legacy and Prepared number programs is byte-identical or smaller,
and the scoped number tests (`tests/issue-8803-…`, `tests/issue-8588-…`) pass.
