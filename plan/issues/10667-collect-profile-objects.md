---
id: 10667
title: Reuse the final LLVM objects to collect native call weights
status: done
completed: 2026-12-31
sprint: current
created: 2026-12-31
updated: 2026-12-31
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
goal: npm-library-support
related: [10656, 10666]
---

## Problem

The training callback runs before LLVM has produced the profile-optimized
objects. The parallel driver removes them after linking. Recovering a call
graph for the next build therefore required saving the LLVM text and raw
profile, merging the profile and compiling the relevant units again.

## Implementation Plan

Expose the final objects to an optional consumer after linking and before
publication. Use the same object paths as the linker. Skip prebuilt quick
units and C runtime sources. Await the consumer before cleaning up. Keep
the previous executables intact when extraction fails. See the
[collection and replay example](../../docs/native-call-weights.md).

## Verification

The two new assertions failed on the parent. The combined tests verify
the final link, order and lifetime of the files, a rejected training
sample, a failed asynchronous collector and both executable outputs.
All 24 tests across four native suites passed.

With LLVM 22.1.8 on Apple Silicon the split global and memory mutation
fixture from 10666 produced four eligible Mach-O objects with five positive
call weights. Extracting those weights directly and retraining from scratch
offered the field reader to the measured caller. The other caller retained
181 noinline sites. Both executables passed the mutation checks.

The change avoids a separate compilation to extract weights. A candidate
with new imports still needs fresh training. The fixture establishes
correctness only. Full TypeScript runtime and build savings remain unmeasured.
