---
id: 10745
title: Literal reads of a wide record answer in a front that LLVM can copy to the site
status: blocked
sprint: current
created: 2026-12-31
updated: 2026-12-31
assignee: ttraenkler/claude-b2
priority: high
horizon: s
feasibility: easy
task_type: performance
area: compiler
goal: npm-library-support
related: [9496, 10353, 10713]
---

## Problem

`__read_wide_key` answers a read of a literal key. It first probes the table of an ordinary object, then tries
the two rows the key had last in a wide record, then calls the general read. It is one function of 41
instructions per call on the native path, too long for `src/native/unit-imports.ts` to offer to other units,
so every read is a call.

Measured 2026-12-31 on `benchmarks/typescript-check-emit` (TypeScript 5.9.3, main c3ff185da4 with PR 10468,
clang 18.1.3 `-O3`, Linux x64, Valgrind, start plus two calls): 2.16 million calls, 88.8 of 1,435 million
instructions (6.2 %), the most of any helper. A census of these calls by receiver: 35 % are a wide record with
the key in the row it had last, 19 % a wide record with the key in another row, 27 % an ordinary object with
its own table, 11 % an array, 4 % a record that lost its shape.

This is the first part of "every object has a shape" (project lead, 2026-12-31): the guarded fast path stands
at the site, and each later part that gives more objects a shape sends more reads through it.

## Implementation Plan

- Module: `src/backend/wasmgc/program/wide-record-key-reads.ts`. No new module.
- `__read_wide_key` becomes a front: "wide record with a shape, key in the row it had last", else a tail call.
  The rest is today's body under the name `__read_wide_key_table`; it tries only the row before the last one,
  since the front has tried the last.
- Asking the row before the table gives the same answer: a wide record publishes its table only after
  retiring its shape (`firstTableRead`).
- Reuse: `cachedRows` (`wide-record-places.ts`) takes the rows to try as a parameter. The reader for
  collection methods keeps both rows and has no front.
- Removed duplicate: the two readers built their locals and the row block separately from the front; one
  `rowRead` builds them for all three, one `passOn` the tail call.
- Quality criterion: no second copy of the row test, `wide-record-key-reads.ts` does not grow by more than the
  front itself, sibling readers keep one shape.

## Acceptance criteria

- The tests of #9496, #10353 and #9683 pass on both backends; a monomorphic read never enters the table reader.
- Fewer instructions on the TypeScript benchmark, no loss of time with training, Octane and Acorn not slower.

## Result

Built on branch `claude/wide-key-front` (cd5a873151), measured 2026-12-31, **not opened as a PR: it does not pay yet.**

Same benchmark, main 37fa9d6b47 against the branch, each compiled in full (B's field ranking), clang 18.1.3 `-O3
-march=x86-64-v3`, Valgrind, start plus two calls:

| | instructions | reader calls | program size |
| --- | --- | --- | --- |
| main | 1,435.9 M | 1.48 M, 36 instructions each | 158.5 MB |
| branch, front offered to units (bodies up to 2,560 bytes, free up to 2,304) | 1,438.6 M | 0.42 M front calls left, 1.16 M table reader | 166.3 MB |

The front is 2,108 bytes of LLVM text, as tight as written by hand, but above today's limits of
`unit-imports.ts` (2,048 offered, 1,536 free), so the limits were raised for the measurement.

Why no gain: on today's main only 21.5 % of the reader's calls are a wide record with the key in its last row
(census of 1.48 M calls: 8.0 % the row before, 4.9 % another row, 5.5 % a record without a shape, 40 % ordinary
objects, of which 21 % with 17 to 64 properties, 16.7 % arrays, 3.2 % no object). For the other 78 % the front
is one more test and a jump.

Next: give the ordinary objects of 17 to 64 properties a shape (object literals such as TypeScript's scanner),
then take this front up again.
