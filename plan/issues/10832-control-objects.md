---
id: 10832
title: Reuse untrained LLVM control objects in repeat training comparisons
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
goal: npm-library-support
related: [10656, 10667, 10652]
assignee: ttraenkler/codex
---

## Why

Repeated TypeScript comparisons compile the same control inputs even when
only the training data changes. The instrumented and optimized objects
can differ from the untrained ones even for identical LLVM source.

## Implementation Plan

- Let callers explicitly supply an object store for the untrained control.
- Key each LLVM unit on its contents, name, effective compiler and exact
  flags. Restore hits in the original link order and rebuild every C file.
- Always compile the instrumented and profile-use sources and link all
  requested programs. Preserve the existing treatment of quick objects.
- Count actual compiler calls on a small training run and compare output,
  flags, ordering and invalidation on source and target changes.

## Structure and quality criteria

Keep `buildTrainedExecutable` in `src/native/build-executable.ts` responsible
for selecting the control phase. Its new `controlObjects` option takes
the existing `NativeObjectStore` interface. Without a control path or
without the store, do no additional I/O or compiler identification.

Use a single `llvmTask` in `src/native/compile-tasks.ts` for synchronous
LLVM inputs and parallel control jobs. In `profileLinker`, hash the exact
LLVM bytes after the training callback. Keep only the digest in a queued
job. Key the control variant separately by basename and use the exact
compilation flags, including CPU, for driver identification. Restore
each hit to the same slot that previously held the instrumented object.

Share the store interface and checksum format between
`src/native/llvm-objects.ts` and `src/native/object-store.ts`. Preserve
the check for missing or empty payloads. Treat damaged entries and
unknown compiler identity as misses. Keep the output layer within budget.

## Results

On 2027-01-01, base `d6eb5b5262e`, Node 25.9.0, Homebrew clang 22.1.8
on arm64 macOS. The small program in
`tests/issue-10832-control-objects.test.ts` used one compiler job at a time
and an in-memory object store. Each row is a single control pass, including
the runtime and link. Timings are observations on a shared machine.

| Control inputs | LLVM units compiled | Control time (ms) |
| --- | ---: | ---: |
| Store disabled | 4/4 | 348 |
| Empty store | 4/4 | 380 |
| Identical repeat | 0/4 | 264 |
| One damaged entry | 1/4 | 259 |
| Changed return constant | 2/4 | 286 |
| CPU changed from native to generic | 4/4 | 337 |

Every run compiled four LLVM units for instrumentation and four for profile
use, compiled the C runtime in each phase, and linked all three executables
in the same object order. One quick object was built once per run.
All three programs returned the expected value. This experiment measures
neither full TypeScript build time nor executable speed.
