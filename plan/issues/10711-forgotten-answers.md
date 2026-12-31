---
id: 10711
title: "What is known of each function stays in memory as long as the function"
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
related: [9820, 9868, 10700, 10704]
---

# Forget what is known of each function in a large program

## Problem

With #10700 and #10704 webpack's compile reaches the emission after 25 minutes and is then killed for lack of memory.
Sampled live heap of 2026-12-31, minute 26: 8.8 GB. 716 MB of it are the packed forms that `verifyIrBackendLegality` reads
of every function before the first is lowered, 383 MB in an earlier sample (minute 13) what `functionContents` read. Each
analysis keeps its answers in a `WeakMap` by function, and a large program keeps its functions until they are emitted.

## Implementation Plan

- One table in `src/ir/analysis/function-answers.ts` holds the answers of all who use `KnownByFunction` or
  `rememberedByFunction`. `ByFunction` gives `functionContents` and `dominanceOf`, which had a `WeakMap` of their own, a
  place in it.
- `forgetManyAnswers` drops the table once 2,000 functions have answers. `acceptPreparedIrProgram` and the emission call it
  between two functions, where nobody holds a packed form that `onPacked` could change. Smaller programs keep everything.

## Acceptance criteria

- A program of more than 2,000 functions does not hold the packed form of each when it is accepted.
- The 805 programs of the byte comparison keep their bytes, also with a limit of one function.
- Quality: one table and one place that forgets, no list of caches to keep up to date.

## Result

`tests/issue-10711-forgotten-answers.test.ts` compiles 2,100 functions: 100 packed forms are alive at the acceptance, 2,100
without the call. The 805 programs keep their bytes with the limit of 2,000 and with a limit of one, which forgets before
nearly every function.
