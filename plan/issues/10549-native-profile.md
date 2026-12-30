---
id: 10549
title: "Native: bound LLVM profile training for large programs"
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
related: [9357, 10633]
assignee: ttraenkler/codex
---

# Keep exceptionally large functions out of both profile passes

The local TypeScript 5.9.3 program built for run 418 had one function
above the 32 MiB LLVM body limit. Clang compiled it once at -O0 and
linked its object into the instrumented and optimized programs. The
rest of that build used profile-guided optimization. This isolates a
build cost without classifying a large function as cold by default.
The 105-minute historical build includes graph compilation and training.
It does not establish a speedup for this change in isolation.

## Implementation Plan

- Keep the ordinary command, object cache, parallel build and allocation
  of incremental units unchanged. Let an automatic training caller opt
  in by passing a positive integral maxTrainingBodyBytes to buildExecutable.
- Have one selector for native source files. Reuse the LLVM definitions,
  declarations and module frame, the existing training callback and
  clang driver. Separate oversized bodies and compile each once.
- Share small callees with bounded available_externally definitions,
  preserve the original address and keep the C exception alias beside
  its storage. Never import an oversized definition into another unit.
- Verify the profile cycle, failure cases, globals, calls and aliases.
  Check the existing large command and incremental data tests.
  Compare full type checking and emit separately from transpileModule.

## Verification

On 0c1db899, the local profile cycle and the large-command and incremental
data tests passed (15 tests across 3 suites). TypeScript 7 and Biome passed.
A review found that transitive callees could be charged once regardless
of multiplicity, and the budgeted path did not reuse the existing frame
size check. Only direct calls now qualify for importing a definition.
The test records both link commands and the single unoptimized object.
When there is no oversized function the standard partitioner still runs.

The original 418 integration is a separate historical measurement.
The automatic profile option remains internal to native build callers.
There is no new CLI switch, automatic execution or speed guarantee.
