---
id: 10910
title: Reuse matching instrumented LLVM units without reusing training data
status: done
sprint: current
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: easy
task_type: optimization
area: ir
goal: npm-library-support
related: [10549, 10652, 10656, 10701, 10832, 10853]
---

## Problem

The native TypeScript check and emit pair repeats expensive LLVM compilation
even when changing only the training workload. Plain control objects already
have a store. A naive reuse of instrumented objects across temporary folders
can silently drop counters for internal functions whose profile names include
the old path.

## Change

Share the existing basename policy for local functions between manual
profiling and opt-in instrumented object reuse. The compiler emits unique
filenames in one directory. Keep instrumented and control lookups separate,
using the actual LLVM bytes, basename, flags and tool identity. Compile the
C driver afresh, relink, retrain and rebuild all profile-use units every time.
Expose separate counts in the TypeScript benchmark with JS2_LLVM_OBJECTS
and JS2_LLVM_JOBS. Leave uncached training and the CLI defaults unchanged.

## Verification

- `tests/issue-10910.test.ts` checks matching and changed units, quick
  objects, link results and fresh profile counts of 3, 7 and 5.
- On 2027-01-01 with clang 22.1.8 on arm64, three of sixteen LLVM program
  units from the archived TypeScript 5.9.3 workload (fa140b988e28) plus
  the C driver took 13.196 s to prepare on the first run, then 0.156 s
  and 0.165 s in fresh directories. The other objects were held fixed.
  Each training binary returned all 21,738 UTF-16 units of the expected
  answer twelve times. This isolates build work, excluding link, training
  and profile use. It does not measure a full build or checker speed.
