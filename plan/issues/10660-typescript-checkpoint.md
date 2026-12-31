---
id: 10660
title: Resume TypeScript check and emit from verified Linear Wasm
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
related: [10650, 10655, 10658]
---

## Problem

The full TypeScript checker can spend about 49 minutes producing the
Linear module before LLVM training and linking start. A failure during
the native stage currently requires repeating that compile.

## Implementation

Preserve the checked module with its exact compiler inputs and timings.
Require an explicit retry in a fresh directory, matching the original
field profile when present. Recheck the module, rebuild both native
executables and require complete answers before admitting a comparison.

## Verification

Node 25.9.0 passed all ten driver tests, including rejection of stale
inputs, incomplete records and altered bytes. Two independent resolutions
of the 29-file TypeScript graph produced the same worker digest. On Apple
ARM64 with LLVM 22.1.8 a local clang shim interrupted the instrumented build
for static and field-ranked fixtures. Both retries matched the original
module and manifest byte for byte and verified the complete plain and
trained answers. The full native workload was not timed here.
