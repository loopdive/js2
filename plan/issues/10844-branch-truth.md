---
id: 10844
title: Keep a short-circuit carrier and reuse its truth value
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
task_type: feature
area: compiler
goal: npm-library-support
related: [9048, 10512]
assignee: ttraenkler/codex
layer-budget-allow-output:
  count: 27
  reason: "2027-01-01: preserve live operands with stores on normal exits and reject escaping branches. The shared box fold and spill matching offset 33 lines. Removing the linear transfer index instead made the nested test take 4.9 seconds."
---

## Problem

The value from `a || b` or `a && b` can have a user beyond a second
truth test. Projecting the result to a bit would lose the value. In a
Linear Wasm experiment on TypeScript 5.9.3 at fa140b988e2, forwarding
the bit on the unchanged arm and also specializing Boolean boxes saved
120,216 out of 2,021,773 helper calls per warm check. This includes
late opportunities and is not a prediction of native performance.

## Implementation Plan

Use the existing private Boolean helper handles in
`internal-gc-carriers.ts` during the closed program rewrite. Match a test
of a local followed by an if returning the same unmodified local on one
arm, then a store, reload and second test. Store the selected value on
both normal exits and reuse the test on the short arm. Retain the
second test on the other arm. Decline transfers that could bypass the
store. Do not copy effects, depend on inferred JavaScript types or change
the stored carrier. Start with the narrow rule and measure real matches.

Quality criterion. Share the local reload, conditional shape and Boolean
box normalization in `branch-truth.ts` between `predicate-flow.ts` and
the closed module rewrite. Keep one walk, preserve shared child arrays
and retain linear transfer propagation in predicate flow. Resolve only
reserved handles against the original table. New direct calls may already
reference helpers that are still awaiting insertion.

Exercise both arms on Linear and WasmGC, saved values, trapping and
mutating operands, shared code and negative structural cases. Require
the same answers and verify the actual emitted calls before publishing.

## Verification

- On ff657ff22f3 with this change, 90 tests passed in eight suites.
  `tests/issue-10844.test.ts` counts exactly 13 calls on each of Linear
  and WasmGC, down from 16 on the original code. It covers negative zero,
  identity, mutation, throwing getters, distinct profile sites and nested
  jumps. The other seven suites cover prepared truth, internal carriers,
  truth profiles, receiver writes, native Boolean boxes,
  predicate flow and Boolean method inputs.
- A combined standalone smoke test on ARM64 with clang 22.1.8 at -O3
  checked identical observable results on the same base ff657ff22f3.
  Linear Wasm grew from 117,284 to 117,290 bytes and Mach-O from
  227,520 to 227,584 bytes. The extra stores are on mutually exclusive
  arms. This small test does not establish a native speedup or a
  full-program size delta.
