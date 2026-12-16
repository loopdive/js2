---
id: 8073
title: "Three `String.prototype.repeat` kernels: merge into one native-runtime body"
status: backlog
created: 2026-12-16
updated: 2026-12-16
priority: low
horizon: m
feasibility: medium
task_type: refactor
area: compiler
goal: ir-full-coverage
related: [8055, 8072]
---

# Three repeat kernels

## Problem

Filed from the #8055 review (follow-up #8072). The repeat build step exists three times:

- `__sh_str_repeat` (`src/stdlib/strings.ts`, `REPEAT_SOURCE`): the self-hosted TS kernel behind the WasmGC
  `__str_repeat` helper (binary decomposition into an exact-length rope). The legacy codegen and
  `src/codegen/ir-native-string-repeat.ts` use it.
- The linear `__str_repeat` (`src/codegen-linear/string-repeat.ts`, `LINEAR_STRING_REPEAT_FN`).
- `buildStringRepeatDefinition` (`src/runtime/wasmgc/values/string-repeat-body.ts`, #8055): the Prepared native
  dynamic lane's kernel (one copy, then doubling `array.copy` into one flat string).

Each takes a count the caller has already validated, so each one's build step is a duplicate. Their result
representations differ (a rope or a flat string), and so do their empty-count arms.

## Implementation Plan

To be written when the issue is picked up. Measure first: which callers each kernel has on current main, and whether
the flat doubling body can serve the WasmGC helper's callers without a length-only consumer regressing (the reason
the rope form was kept). Linear stays a separate backend, but its algorithm should match.
