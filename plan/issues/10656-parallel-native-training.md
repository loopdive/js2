---
id: 10656
title: Bound concurrent clang jobs in automatic profile builds
status: done
completed: 2026-12-30
sprint: current
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
goal: npm-library-support
related: [9375, 10549, 10652]
assignee: ttraenkler/codex
---

## Why

After splitting large TypeScript programs, a single clang invocation still
visits independent translation units in sequence for each LLVM pass.
Keep the same units, flags, profile checks and link order while allowing
a caller to choose a bound on concurrent compilation.

## Plan

- Share the command build's bounded scheduler and the automatic profile
  stages. Keep the synchronous API unchanged.
- Compile each exceptional unit once at -O0. Reuse its object in both
  profile stages and in the optional untrained control.
- On failure wait for all active jobs before cleaning up. Publish the
  control and final outputs only after both link successfully.
- Exercise a custom entry, aligned control, concurrency, failures and
  output ordering with small programs. Measure full TypeScript separately.

## Verification

The optional API is `await buildTrainedExecutable(binary, output,
{ compiler, train, maxTrainingBodyBytes, jobs, control }, main)`. The job
count is capped at the available parallelism. A plain clang driver is
required. Omit `control` to skip the plain build. Otherwise pass a second
filename beside the result and read `controlMs` separately. The control
reuses the exact quick objects, compiles all remaining sources afresh
without profiling and retains the original link order.

On c97d4e17 plus this change, the four targeted suites for automatic
training, training budgets, native jobs and explicit profiles passed
22/22 on macOS ARM64, Node 25.9.0 and LLVM 22.1.8. The TypeScript 7
checker and Biome passed. On the small custom entry the ARM64 text
from `otool -t` matched in two serial builds and one parallel build.
All three trained executables were 55,568 bytes. Even the two serial
binaries had different UUIDs and signature identifiers. This check
establishes neither full-program speed nor a build-time gain.
