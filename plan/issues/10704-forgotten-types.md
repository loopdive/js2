---
id: 10704
title: "The type flow of a program stays in memory until the end of the compile"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: compiler
goal: npm-library-support
related: [9554, 10010, 10700]
---

# Forget the types once the program is lowered

## Problem

webpack gets through its analysis since #10700 and then runs out of memory. Sampled live heap of its compile on 2026-12-31
(one sample per MB, `HeapProfiler.getSamplingProfile`): 9.1 GB in the 15th minute, 1.4 GB of it from `knownTypesWhile`.
Three places keep the flows: the checker, for each file (`found` in `ownChecker`); the analysis options, those of the
proven parameters and of the whole program; and `runs` in `whole-program.ts`, the last run of each entry.

Hardly anybody asks for a type once the program is lowered: a trial on 120 of the byte comparison's programs saw no such
question. The review found two that do: a second try of a small program on a stored library, which lowers the same analysis
again, and the declarations of a direct compile.

## Implementation Plan

- `ForgetsTypes.forgetTypes` (`src/shared/found-types.ts`) on the checker of `ownChecker` drops what was found.
  `FindTypes.forget` does the same for what `standaloneSourceAnalysis` and `whole-program.ts` hold. Who asks later waits
  for another flow, which may know less than the first.
- `prepareWholeIrProgram` calls it after its last question, `askedKeys`, where the program is large. From that size on the
  console library is not tried twice either, so both ask `isLargeProgram` (`program-parts.ts`, moved from
  `console-library.ts`).

## Acceptance criteria

- No `ProgramFlow` of a large program is alive once it is prepared.
- The 805 programs of the byte comparison keep their bytes.
- Quality: one way to start over in `standaloneSourceAnalysis`, for a new analysis and for forgetting; one size from which
  a program counts as large.

## Result

`tests/issue-10704-forgotten-types.test.ts` counts the live flows with `v8.queryObjects` for a program of two files with a
class: none once a large one is prepared, and those of a small one stay for a second try. The 805 programs keep their
bytes.

A first version left out `runs` and so kept the flow of every program with a class; the review found it.
