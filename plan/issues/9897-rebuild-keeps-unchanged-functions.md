---
id: 9897
title: "A build after an edit keeps what the middle end made of unchanged functions"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
parent: 9375
related: [9375, 9820, 9868, 9188]
assignee: "ttraenkler/claude-incremental-rebuild"
loc-budget-allow:
  # 2026-12-27: one more import line. The registry comes from newAllocations(), and its type is still named.
  - src/ir/prepared-program/program-source.ts
---

# #9897 — A build after an edit keeps what the middle end made of unchanged functions

A child of [9375](9375-rebuild-only-what-changed.md).

## Problem

A compiler that keeps running does everything again after an edit: Acorn takes about 19 s for a fresh build in a warm
process and as long after one new statement. Measured on 2026-12-27 on `dc3582f42`, functions that reach the middle end
unchanged, of 480:

| Edit | As they are | Without allocation numbers | Without line numbers in texts too |
| --- | --- | --- | --- |
| Another constant | 477 | 477 | 477 |
| A new statement | 68 | 425 | 479 |
| A new helper | 27 | 346 | not measured: unit numbers shift |

What an edit changes is almost nothing. What hides that are running numbers: an allocation site is numbered over the
whole program.

## Implementation Plan

9375 planned to record which facts about others each step asked for. Comparing is simpler and cannot forget a question:

- Steps over the whole program run in every build. Behind each, a function that came out as in the last build is replaced
  by the object of that build (`handOn` in `src/ir/rebuild/last-build.ts`).
- Steps over one function remember their answer by that object (`once`), with the rows of the allocation registry they
  changed, their counts and whether the function is cleaned up. Everything else that is remembered by function (9820,
  9868) works across builds without a change.
- `src/ir/rebuild/same-function.ts` compares two functions and pairs their sites. The site of this build takes over the
  number of the last one. So that the numbers cannot meet, a build hands out none that the last one still uses.
- One place says which steps look at one function (`function-passes.ts`); the ones that lay in the middle end move there.
- Off unless `rememberBuilds(true)` was called. A fresh build is what it was.

### Acceptance

- Every rebuild has the bytes of a fresh build.
- While the compiler checks itself, a remembered answer is made again and compared.
- Code quality: no pass knows of rebuilds, one comparison, one place for the memory.

## Result

2026-12-27, on `dc3582f42`:

- 4,025 builds in processes that remember, over the 805 programs of `scripts/prepared-byte-identity.mts`: each program,
  three edits of it (a line in front, a new function, another digit) and the program again. All are what a fresh build
  gives.
- Acorn after a new statement, a new helper and another constant: the bytes of a fresh build, for the new statement
  also with the self-checks on.
- Acorn in a warm process, two processes of each version in turns, builds 2 and 3: 19.6, 19.1, 18.7, 18.6 s without and
  18.4, 18.3, 17.8, 19.0 s with the last build. The middle end alone went from about 3.8 to 2.7 s in a trial.

### Not covered

- Texts of errors name a source line, so a function with such a text is another one when it moves (55 of Acorn's 480).
- Unit numbers shift when a function is added in front of others.
- Lowering, acceptance, emission and the final passes do not hand on yet. That is where most of a rebuild's time is.
- Nothing calls `rememberBuilds` yet but the tests: there is no command that keeps running.
