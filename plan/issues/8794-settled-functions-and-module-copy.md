---
id: 8794
title: "The Prepared path copies the finished module where nothing reads the copy"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: s
feasibility: easy
task_type: performance
area: ir
language_feature: compiler-internals
goal: ir-full-coverage
sprint: current
parent: 7354
related: [7380, 8730]
---

# The Prepared path copies the finished module where nothing reads the copy

## Problem

`beginPreparedPresentationFinalization` copies the whole module, so that `completePreparedPresentationFinalization` can
prove the emitted one unchanged. With the Prepared self-checks off (#7380), as in every production compile, nothing is
observed and the copy has no reader.

The issue began with a second part, the clean-up and verifier rounds over functions no pass changed. #8730 landed the
same change first.

## Measurement

2026-12-23, test262's `assert.js`, `sta.js` and most of `temporalHelpers.js` with an empty test, six interleaved runs:
peak memory 988 MB with the copy and 919 MB without it.

## Implementation Plan

`src/compiler/ir-program-presentation.ts`: the module is copied only where there are observations of the original.
With the self-checks on, the copy and the comparison stay. No new module, no option.

The risk: without the copy the module holds instructions and types that are constants of the compiler, shared by every
compile of the process. No step after the copy may write to one. To prove and to pin with a test.

## Acceptance criteria

- The programs of `scripts/prepared-byte-identity.mts` are byte-identical.
- No step after the copy writes to an object two compiles share.
- The existing finalization tests pass with the self-checks on and off.
- Quality: one changed line and its comments.

## Result

2026-12-23, self-checks off as in production, against main 4abe7732:

- 805 of 805 programs give the same line.
- No shared object is written: with every object a second compile meets again frozen (42 over the 805 programs), a write
  would throw, and all 805 lines are still the same. By reading: `widenNonDefaultableTypes` alone writes in place, and
  only into slots with a type index, which no constant has; the passes of `internalGcCarriers` make new objects.
- `tests/issue-8794-no-module-copy.test.ts` compares every object two compiles share before and after the finalizers.
  It fails where a step writes into one (tried with a mark on the shared empty block type). Its first version never
  reached the finalization; a review found it.
- The same source, eight interleaved runs on main 295ffe8b: memory 710 → 658 MB (median peak), −7 %. CPU 12.82 → 12.71 s
  and wall 8.56 → 8.40 s (median, on a loaded machine) are within the noise.
