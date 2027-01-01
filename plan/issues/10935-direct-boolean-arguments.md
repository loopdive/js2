---
id: 10935
title: Pass known Boolean arguments directly to predicate parameters
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: optimization
area: ir
goal: npm-library-support
related: [10854, 10931]
layer-budget-allow-output:
  count: 70
  reason: "2027-01-01: Direct calls must match before hidden context operands are appended. Reusing the later guarded matcher would lose undefined on a method miss. Both paths now share the input proof, entry construction and naming."
---

## Problem

The TypeScript checker passes a Boolean and an absent option to a helper
whose two parameters are only tested for truth. The direct calls account
for 27,458 of 1,260,320 dynamic truth checks on one warm check and emit
of the 30-file graph at 9875beb1e2e5. These counts precede LLVM. They
are evidence for choosing a workload, not a proof of types or a speedup.

## Safety and scope

Project a direct call only when the caller provides known Boolean inputs
or canonical undefined and the callee observes only their truth values.
Keep the original signature for indirect and unproved calls. Avoid copying
the function body. Preserve tail calls and hidden invocation arguments.
Exercise both memory targets, including callers that observe undefined,
mutate parameters or supply arbitrary values through a function reference.

## Implementation Plan

Use the backend's existing predicate proof and entry mover in
`src/backend/wasmgc/program` during invocation-context lifting. Share the
Boolean ABI and canonical undefined check with guarded calls. Keep the
physical projection separate from method guards. A miss there must pass
the original JavaScript argument to the dynamic method.

Require unchanged output on both targets and a typed direct edge in the
emitted program. Reject mixed uses. Check that the original entry forwards
unknown values to one shared implementation, without a second body or a
second predicate proof algorithm.

## Validation

The original TypeScript 5.9.3 modifier worker with cached fields and its
three wrappers produced the same answers as Node 25.9.0 on both targets.
The detached closure case grew by 61 Linear bytes and 63 WasmGC bytes.
The new adapter keeps the original signature for arbitrary call sites.
The strict tail test recurses 100,000 times through the escaped function.
A separate receiver-sensitive call goes through dynamic dispatch and
preserves the distinction between omitted and explicit undefined.

A diagnostic on Apple M4 with LLVM 22.1.8 used the same cached node for
16,384 iterations. It alternated the JavaScript-file flag and summed the
effective and syntactic flags (73,728). The native executable grew from
125,392 to 125,440 bytes. Across 24 alternating process pairs the median
candidate/control instruction ratio was 0.9213. Each measurement covers
module initialization including the loop after native runtime preparation.
The test does not measure full checker speed, memory or build time.
