---
id: 9663
title: "A build after an edit takes over the unchanged functions of the last one"
status: in-progress
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: m
feasibility: medium
task_type: performance
area: ir
goal: performance
sprint: current
parent: 9375
depends_on: [9445, 9652]
related: [9188, 9376, 9391, 9437]
---

# A build after an edit takes over the unchanged functions of the last one

Request (project lead, 2026-12-26): use the store everywhere.

## Problem

The function store (#9188) answers four stages of the middle end. For that it turns every function into bytes, four
times, and makes new objects of the answers. So nothing that is remembered by a function's object (its contents, its
dominators) holds for the next build, and no step outside the stages gains.

Acorn as one file, second build of a process, one line edited, 2026-12-26 on `claude/one-type-flow`: 208 of 499 functions
are the same after the lowering. The others hold the place of a method in its file, which the edit moved.

## Implementation Plan

- `function-objects/previous-build.ts`: at two places of the pipeline a function that equals the one of the last build is
  replaced by that object (`asInLastBuild`). `remembered` keeps the result of a step by the function's object, together
  with the facts of the program that it goes by, and runs it again where they are others.
- `functionStage` answers from the object first, then from the bytes. A stage that takes no longer than its bytes
  (`hygiene`) has only the first.
- The steps between the stages go through `remembered`: local records, folded reads, divisions, wide integers. The facts
  of the last two are the ranges of the function's values (`IntegerRanges.answersAs`).
- A method is named by owner, key and number instead of its place in the file (`prototype-method-targets.ts`).
- The compiler in the background (`--keep-warm`) keeps its last build.
- With `JS2WASM_VALIDATE_PREPARED=1` every answer is made again and compared.

Acceptance: the bytes of a fresh build after every edit; no second copy of a step; a single build is not slower.

## Result

- Acorn: 490 of 499 functions are taken over after the edit, and 488 of 497 finished ones are the object of the last
  build. The build took 32.7 s instead of 36.8 s with the middle end alone (one run each, two processes at a time on 4
  cores), with the bytes of a fresh one.
- `attachProviders` is remembered too, and a finished function is frozen once. Acorn after the edit: 29.8 s (one run, not
  measured side by side with the figure above).
- The 805 proving programs, each built twice in one process: the bytes of the base, both times.
- `keptFunctions` carries over that a function is finished (no pass changes it any more). Without that the passes ran on
  47 of 471 questions again.
- Seven kinds of edits in `tests/issue-9663-last-build.test.ts`, with the self-check on and off, on both backends.

## What is left

Of 31 s after an edit, measured by a CPU profile: 7.5 the passes over the finished module, 5 the middle end, 3.6 source
to IR, 3 the object flow, 2.5 the acceptance, 2.2 the emission. The passes over the finished module and the emission
number types and functions by position. They need the link step of #9375 first.
