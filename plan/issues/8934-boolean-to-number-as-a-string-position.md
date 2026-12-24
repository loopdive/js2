---
id: 8934
title: "A boolean converted with + as a string position crashes the compiler"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ir
language_feature: strings
goal: ir-full-coverage
sprint: current
related: [8933]
---

# #8934 — a boolean converted with + as a string position crashes the compiler

## Problem

Found on 2026-12-24 by comparing random programs with Node (main `93444e9a1`). On the Prepared path, on WasmGC and linear memory, these throw out of the compile:

```js
function f(a) { return "gh"[+(a > 0)]; }
function f(a) { return "gh".charAt(+(a > 0)); }
function f(a) { const i = +(a > 0); return "gh".charCodeAt(i); }
```

- with one call: `native source object ABI: existing callable differs from selected source signature`
- with a second call at an ordinary position: `native source object ABI: inconsistent call signatures`

`"gh".charCodeAt(a > 0)`, `"gh".charCodeAt(-(a > 5))`, `"gh".charCodeAt(+"1")` and `"gh".slice(+(a > 0))` are right.

## Cause

`nativeCallAbiBindings` (`src/backend/wasmgc/program/native-invocation-abi.ts`) builds the signature from the types of the
actual arguments. The likely reason is that `+` on a boolean yields a value of another machine type than the f64 that the
routine takes, and that no conversion is put before the call. This was read from the code and the messages, not traced.

## Implementation Plan

- Find where the position of `charAt`, `charCodeAt` and a string element read becomes a call argument, and pass it through the
  existing numeric conversion that `slice` already uses. No special case for `+`.
- Do not loosen the check in `nativeCallAbiBindings`: it caught a real mismatch.

## Acceptance criteria

1. The three programs above, and one with both an ordinary and a boolean position, answer as Node does on both backends.
2. No bytes change for programs whose position is already an f64.

## Result (2026-12-24)

The cause was not the call. `+` on a boolean converts its i32 to an f64, and the position is converted back with
`i32.trunc_sat_f64_s`. The integer pass (`src/ir/passes/narrow-integers.ts`) replaced that pair by the i32 before it, which is
typed as a boolean, so the call got a boolean where the routine takes a number. The pass now keeps the conversion where the
word is a boolean (`WordValues.isBoolean`). The check in `nativeCallAbiBindings` is unchanged.

Test: `tests/issue-8934-converted-boolean-as-position.test.ts`, on both backends, against Node.
