---
id: 11004
title: Bound temporary LLVM input files by the number of active clang jobs
status: done
sprint: current
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: optimization
area: ir
goal: npm-library-support
related: [10978, 10910, 10650]
---

## Problem

The TypeScript 5.9.3 check and emit baseline b9bfd629fe78 produced 17 LLVM
inputs totaling 972.92 MiB. The two largest were 240.87 MiB together.
All inputs stayed on disk until final linking. The native driver also
kept their text available in memory. The training callback can inspect or
change files, so the existing contract must remain available.

## Implementation Plan

- In src/native/build-executable.ts offer an explicit immutable input mode
  for parallel training. Report actual link inputs in order, including the
  precompiled large body. Preserve default file visibility for callbacks.
- In src/native/compile-tasks.ts materialize an immutable LLVM source for
  the lifetime of a single clang task. Cache hits need no source file.
  Keep stable names, fresh profile generation and exact object order.
- In benchmarks/typescript-check-emit/build.mjs expose this mode for
  constrained disks and preserve the input digests used by comparisons.
- Check link outputs, profile collection, cache reuse, source lifetimes and
  error handling. Compare both modes on the same input and toolchain.
  Measure disk space separately from build time and program performance.

## Results

With Node 25.9.0, clang 22.1.8 and two jobs on 2027-01-01, a small
counter program split into eight large bodies and four regular units
had 197,740 bytes of LLVM files live at once by default and 24,026
with bounded inputs. Total LLVM writes rose from 197,740 to 208,804
bytes. Both orders produced the same ordered input digests, the same
6,000 result and the same executable sizes (89,288 plain, 89,296 trained).
Builds took 1.70 and 2.04 seconds by default, 1.84 and 1.96 seconds
bounded on a shared machine. These runs cannot establish a speed change.
With a single dominant large body the peak only fell from 190,966 to
186,778 bytes. The cap applies to LLVM source files alone. It does not
reduce the live profile data, objects or retained source strings.

The TypeScript driver opts in with JS2_LLVM_BOUNDED_INPUTS=1 and an
explicit job count. The two largest archived units give an upper bound
for two jobs on that input. A complete TypeScript build remains to be
measured with sufficient scratch space.
