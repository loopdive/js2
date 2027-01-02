---
id: 11068
title: Optimize hot calls across the code files of very large native commands
status: done
completed: 2027-01-02
created: 2027-01-02
updated: 2027-01-02
priority: high
horizon: s
feasibility: high
task_type: performance
area: compiler
goal: performance
related: [10841, 10633]
assignee: ttraenkler/codex-astra-large-link
---

## Implementation Plan

Use the existing profile-guided link for oversized commands whose functions
must occupy multiple units. Keep the existing Apple toolchain checks and the
limits on individual units. Leave separate data and entry files, worker
programs, profile collection and automatic training alone.

Exercise the boundary for one large function and for several functions.
Check that diagnostics still reach the caller. Compare on separate training
data with the original linear module and verify both runs against the
reference. Check file size as well as time.

## Result

Both LLVM partitioners report whether the command splits function definitions.
The check excludes data and entry files. For oversized commands the writer
records the actual number of units after writing the last function. This
includes the space for function headers and linkage attributes.

The comparison on arm64 used Apple clang 21 and optimization level 3.
Each round ran both full calls in fresh processes in rotating and reversed
order. Each profile was collected on separate data from package tests.
All native variants of each timed task used the same linear module.
Times are medians of the second calls. The paired change compares the new
link to the old one with the same profile.

| Program | Plain ms | Profile ms | Profile with ThinLTO ms | Paired time change | Faster pairs |
| --- | ---: | ---: | ---: | ---: | ---: |
| TypeScript | 214.5 | 169 | 149.5 | -11.55% | 14/14 |
| ESLint | 661 | 537 | 526.5 | -2.36% | 9/14 |

The TypeScript workload checks and emits one file of 40 units eight times.
The ESLint workload applies six rules to the parser source three times.
The smaller difference for ESLint is inconclusive. Executable size grew
from 157,002,144 to 169,884,688 bytes and from 73,464,352 to 83,100,352
bytes respectively, compared with using the same profile without ThinLTO.
These measurements do not establish an improvement in build time.
