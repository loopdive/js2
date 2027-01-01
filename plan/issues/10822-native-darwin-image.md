---
id: 10822
title: Share initial native memory pages on Darwin until written
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: easy
task_type: performance
area: compiler
goal: npm-library-support
related: [9375, 10752]
---

## Problem

The native runtime copies every byte of a large initial memory on macOS.
In a separate page probe of the archived TypeScript 5.9.3 checker, 2,953
of 3,574 file-backed pages remained shared after twelve checks with emit.
Measure private copies separately from process memory and elapsed time.

## Implementation Plan

- Share the page check in src/native/system/posix-c.ts. Use Mach vm_copy
  for aligned ranges, retaining runtime-c.ts's one memcpy on failure.
  Keep Linux and Windows behavior and source permissions unchanged.
- Have src/native/llvm-definitions.ts choose alignment from the clang
  target. Reuse this definition for whole modules and command-data.ts
  when a cached program needs a new data object. No duplicate alignment
  logic or extra scan of the data. Keep small constants unpadded.
- Verify the Darwin mapping, independent writes, unaligned ranges and
  identical layout after a payload change. Check non-Apple targets too.
  Shared worker initialization is tracked separately.

## Verification

On Apple Silicon, the test saw a private page immediately after preparation
on c8fd64c1f8f. With the change it detects a file-backed page, writes to
an unaligned destination, then finds that page private and the source page
still file-backed. The cache test checks byte equality of each LLVM input
after a same-size payload edit, corruption and a changed offset.

In a separate startup diagnostic, an arm64 executable reconstructed from
the archived 418 checker selected memcpy or vm_copy for the same aligned
58,589,184-byte image. Both modes ran one TypeScript check with emit per
process and returned the same 21,738 UTF-16 units. After a warmup pair,
eight alternating pairs gave median peak RSS of 263,225,344 and
200,212,480 bytes respectively (lower with vm_copy in all eight).
Process times including output were 97.73 and 88.58 ms, with six wins.
The machine was busy. This tests the mechanism in an archived program,
not the warm performance of the current compiler. A program that overwrites
most pages can pay more in page faults than it saves during initialization.
