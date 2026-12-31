---
id: 10752
title: "Native programs map what their memory begins with"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: easy
reasoning_effort: medium
task_type: performance
area: codegen
language_feature: none
goal: performance
related: [9375, 10738]
---

# #10752 — Map the memory's first contents

## Problem

A native program copies its data segments into its memory at each start. After `--evaluate-start` they can be large:
TypeScript's checker with its library files has 86 MB in 93,854 segments. Copying them takes 30 of the 50 ms of a run,
and a run reads few of them.

## Implementation Plan

- `src/native/memory-image.ts`: a module with 1 MB of data or more, and small gaps, gets one segment on whole pages before
  it is translated. The object store and the translation see the same module.
- Its constant is aligned to pages. `js2_memory_image` in the runtime moves its pages into the memory (`mremap` on
  Linux), where the system reads a page of the file when it is used. Elsewhere, and if that fails, it copies.

Acceptance: such a program starts without a copy and answers as before. Modules with less data, passive data or data far
apart stay as they are.

## Result

A program that keeps 300,000 objects from its start (126 MB) and reads all of them: 103 to 106 ms in place of 151 to
156 ms (median of 15 new processes, two rounds in turns, Linux x64, clang -O3, 2026-12-31).
