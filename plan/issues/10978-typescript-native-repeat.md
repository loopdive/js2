---
id: 10978
title: Rebuild the TypeScript LLVM pair from a completed Linear module
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
goal: npm-library-support
related: [10660, 10658]
---

## Problem

The TypeScript 5.9.3 check and emit runs on 6e7d1ec9a2f0 and 9875beb1e2e5
spent 1,084 and 2,992 seconds respectively in the Linear compiler process
before building the LLVM pair. Repeating the native experiment with a
different job count or object store repeats that work even with identical
inputs. The existing resume command intentionally rejects completed builds.

## Implementation Plan

- Add an explicit native repeat mode to benchmarks/typescript-check-emit/run.mjs
  with a fresh output directory and the same optional field ranking arguments.
  Keep the fresh and interrupted build commands distinct.
- In checkpoint.mjs share verification of completed build artifacts with compare.
  Validate the source build against the current identity and checkpoint.
  Reject stale modules, changed training, timings and missing artifacts.
- In build.mjs reuse only the verified Linear bytes. Recheck the Wasm answers,
  run the existing plain and trained native pipeline, and check its answers.
  Distinguish the original Linear costs from repeat validation and native time.

## Acceptance

Check the CLI, incomplete and inconsistent inputs and field ranking with
the driver tests. Compare fresh and repeated native fixtures, including
an interruption retry control and the complete diagnostic check. Check the
full TypeScript reference on Node and Bun AOT. Treat checker throughput and
native build time as separate measurements.

## Result

All 15 driver tests passed on Node 25.9.0, including the full TypeScript reference and Bun 1.5.0 AOT.

On Apple ARM64 with LLVM 22.1.8, fresh one-job and repeated two-job fixtures matched for static and pinned field order. Identical Linear modules, checkpoint bytes, LLVM inputs and native code. Mach-O UUIDs and signatures differ. Both plain and trained programs passed all 12 output checks and the extra verification. Interrupted retry passed. The driver rejected a completed resume, an incomplete rebuild and missing field training.

The checkpoint reader also verified two archived full builds against their original identities. This change saves repeated compiler work. The native checker runtime is unchanged by design.
