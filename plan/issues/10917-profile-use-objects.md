---
id: 10917
title: Reuse LLVM objects only for identical merged training profiles
status: done
sprint: current
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: easy
task_type: optimization
area: ir
goal: npm-library-support
related: [10832, 10910]
layer-budget-allow-output:
  count: 15
  reason: "2027-01-01: Checking both driver and cc1 inputs and hashing merged counts takes 10 lines. Five more separate the three stages explicitly. Omitting those checks could reuse code trained on different counters."
---

## Problem

The last pass of an automatic native build recompiles every LLVM unit
even when fresh training reproduces identical counts. The raw counters
and the temporary profile filename can both change on each run.

## Implementation Plan

Use one identity for exactly matching merged profile bytes, compiler,
effective flags, module basename and LLVM text. Keep local function names
stable in both phases. Decline ambiguous profiles. Retrain, compile C and
link every time. Report final-pass reuse separately from the control and
instrumented phases in the TypeScript checker.

## Verification

The native tests use real clang and llvm-profdata. They exercise matching
bytes under different names, 17 to 5 to 17 at a fixed path, ambiguous
driver and cc1 inputs, changed source, a separate final-pass store,
fresh training and relinking. Three focused tests passed on Apple M4
with Homebrew clang 22.1.8 on 2027-01-01.

Before integration a partial rebuild of the TypeScript 5.9.3 checker
(fa140b988e28) held 14 objects fixed. Translating three of sixteen LLVM
units plus C before the final link took 8.279 s cold, 0.132 s on replay,
8.218 s after changing the training count, 0.122 s after restoring it and
7.984 s independently without final-pass reuse. One sample per variant.
All five executables returned the expected 21,738 UTF-16 code units twelve
times each. The independent build reproduced all three object hashes.
These units represent 2.69% of LLVM source bytes. This is a build-phase
experiment and gives no speedup estimate for a full build or checker run.
