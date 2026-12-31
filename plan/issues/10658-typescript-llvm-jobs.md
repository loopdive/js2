---
id: 10658
title: Expose bounded LLVM training jobs in the TypeScript benchmark
status: done
completed: 2026-12-30
sprint: current
created: 2026-12-30
updated: 2026-12-30
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
goal: npm-library-support
related: [10650, 10655, 10656]
---

## Problem

The checker benchmark runs LLVM on a large set of independent units.
The serial driver takes a long time to produce each pair. A comparison
with field training doubles that work.

## Implementation

Use the native training API with a requested job count, leaving the
synchronous path available for comparing earlier revisions. Share profile
collection and input accounting. Let the concurrent driver compile the
control, keeping the same module and link order in each build. Reject an
invalid limit or an incompatible compiler before the costly compile.

## Verification

Run the small field-trained fixture through both drivers, including a
single-job limit and two jobs. Check full answers, input and module digests
and machine instructions. The real checker timing is a separate run.

The nine driver tests passed on Node 25.9.0. With LLVM 22.1.8 on Apple
ARM64, all three fixture builds had identical Linear bytes and LLVM input
hashes, identical field profiles and the same machine text per executable
(plain and trained compared separately). The two-job fixture showed no
reliable build-time advantage. No speed claim follows from this smoke test.
