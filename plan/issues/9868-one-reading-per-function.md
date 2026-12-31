---
id: 9868
title: "A function is read into columns once, for all passes that ask"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: codegen
goal: performance
parent: 9375
related: [9375, 9853, 9820]
assignee: "ttraenkler/claude-incremental-rebuild"
---

# #9868 — A function is read into columns once, for all passes that ask

A child of [9375](9375-rebuild-only-what-changed.md) and the second group after [9853](9853-packed-clean-up.md).

## Problem

Since 9853 the clean-up round changes a function as columns of numbers. Every call reads the function from its objects
and throws the columns away at the end. An Acorn build asks about 7,300 times for a function in this form, and 5,300 of
these ask for one that was read or handed out before. The analyses beside it (types, definitions and uses of values) walk the
objects of the same functions again and collect their answers in hash maps.

## Implementation Plan

- `src/ir/packed/reading.ts`: `readingOf(fn)`, the columns of a function, remembered by function. `onPacked` moves here:
  it takes the columns of a function, changes them in place, and remembers them for the function it answers. Nothing is
  copied.
- `src/ir/packed/read-function.ts`: how a function is read, split from `PackedFunction`, which keeps what passes ask
  and change.
- The table of fixed parts is shared by all functions of the process and started anew when its texts hold 10 million characters. The callers of
  `cleanUp` no longer hand it in, so the ordinary pipeline calls `runHygienePasses` again as it did before 9853.
- `irValueTypes`, `definitionsOf`, `useCountsOf` and `usesOf` walk the columns. `src/ir/analysis/by-value.ts` holds their
  answers: an array by value with the order of a `Map`.

The end state has no objects between the lowering and the emission. Until then, the next groups are chosen by which
conversion they remove.

### Acceptance

- The 805 programs of `scripts/prepared-byte-identity.mts` and Acorn have the same bytes as before.
- After a change, the remembered columns say what a new reading of the answer says.
- The middle end is faster in a fresh build.
- `src/ir/packed` is part of the clean analysis layer (`check-compiler-boundaries.mjs --mode inventory`).
- Code quality: one way to read a function, no pass hands tables through, no cast from number to value in a pass.

## Result

2026-12-26, against 9853 merged with 9820 (`0f61296a1`):

- 805 of 805 programs give the same output, and Acorn has the same bytes.
- 11,000 random functions, each through every pass of the clean-up and compared with the passes before 9853: the same
  functions, and the remembered columns are those of a new reading, for the answer and for the function given.
- Acorn, builds 2 to 4 of a process, two processes of each version taken in turns on 4 cores, medians:

| What             | Before | After  |
| ---------------- | ------ | ------ |
| Clean-up rounds  | 0.71 s | 0.40 s |
| Whole middle end | 3.9 s  | 3.7 s  |
| Whole build      | 19.8 s | 19.5 s |

- The whole build scatters by 1 to 2 s in both versions, so its difference is not proven by these runs. Three more
  processes of each version, taken in turns on a slower machine, gave 20.1 s before and 20.0 s after.

### Tried and dropped

- One remembered list of the instructions of a function for all passes that walk it: no gain, most functions are walked
  only a few times between two changes.

- Taking over only what a pass on objects changed, instead of reading its answer anew: right in 4,160 readings, but it
  saved 0.1 s of 0.58 s. Most of the reading is the first one of each instruction, which finds the number of its fixed
  part.

### Not covered

- The other passes still make objects, which are read anew: 2,000 readings per Acorn build.
