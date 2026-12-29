---
id: 10456
title: Guard recursive calls on proven string inputs
status: done
created: 2026-12-29
updated: 2026-12-29
completed: 2026-12-29
priority: high
reasoning_effort: medium
feasibility: medium
task_type: performance
area: compiler
goal: performance
---

## Problem

The general version calls back through its original entry even at
string leaves for which specialization proved a side-effect-free identity.

## Implementation Plan

Use the existing string identity set in src/ir/passes/guess-parameters.ts
to route general bodies through withStringGuards for direct recursion.
Share the direct identity filter with the later scalar argument pass.
Avoid adding any new guard logic, allocation sites or runtime calls.
Check that getters are evaluated once, effects and modified results
retain recursion and the missed arm preserves the original call.
Validate both layouts and compare native code on unchanged sources.
Keep only a measured improvement without a stable control regression.

## Verification

A common predicate keeps the transformation on the standalone native
Boolean path outside size-first mode. The tests for #10374 check both
call sites independently and require the original entry on a miss.
A counted indexed getter and two separately caught conversions cover
recursive exceptions. All 15 tests and 17 neighboring tests passed with
allocation verification. Native builds on b90661da25 improved in 30,
31 and 29 of 32 pairs for clsx with two arrays, one changing array and
mixed arguments. The tested compiler and the policy-gated version
emitted identical machine code on all three.
