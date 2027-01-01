---
id: 10797
title: "Native programs: large pages for a large linear memory"
status: done
created: 2026-12-31
updated: 2027-01-01
completed: 2027-01-01
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: performance
area: codegen
language_feature: none
goal: performance
related: [10191, 10793]
layer-budget-allow-output:
  count: 45
  reason: "2026-12-31: how much a large memory grows by, and the request for large pages on each system"
---

# #10797 — Large pages for large memories

## Problem

A native program whose objects fill hundreds of megabytes reads them all over the place, and most reads miss the
processor's table of pages (TLB) with pages of 4 KB. Linux has pages of 2 MB, but in its usual setting (`madvise`) only for
memory that asks for them. It gives one only where the whole 2 MB may be used at the first access, and memory grew by
about 1 MB at a time.

Tried on the finished native `tsc` 5.9.3 by a library that asked for the whole memory (12-31): 675 files 2.50 to 2.60 s, with
large pages 2.42 to 2.48 s. js2's `src/wasm/model` 32.0 s, 30.5 s with them (one run each). The memory in use stayed the same.

## Implementation Plan

- `src/backend/linear/bump-allocator.ts`: memory also grows by a 32nd of its size, and from 64 MB on it ends at a multiple of
  2 MB. Less near 4 GB, where it is a 32nd of what is left. The code to grow was written out at each
  allocation; it becomes one function.
- `src/native/runtime-c.ts` asks for large pages from 64 MB on, `system/posix-c.ts` does it on Linux. The address range of a
  memory begins at a multiple of 2 MB. Small programs keep small pages, because to clear 2 MB takes longer than their start.

## Acceptance criteria

- Every allocation test holds; a program of more than 64 MB has large pages on Linux.
- Code quality: one function that grows memory, one function per system.

## Result

A native program with 2.5 million objects: 72 of the 73 MB beyond the first 88 MB are in large pages (`/proc/PID/smaps`).
One bound in the tests of #10191 rises by 3 %, from 2,600 to 2,680 MB, one in the test of #10763 by 2 MB.
