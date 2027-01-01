---
id: 10839
title: "Large programs: a refused function and the census of instructions hold gigabytes"
status: done
assignee: ttraenkler/npm
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: compiler-internals
goal: npm-library-support
sprint: current
layer-budget-allow-middle:
  count: 145
  reason: "2027-01-01: the lists that hold numbers instead of objects are new (frozen-list.ts, CensusBuffers); three copies of the walk over roots are folded into one here, and no other code of these modules is unused"
related: [9290, 9021, 9506, 10727]
---

# Large programs: a refused function and the census of instructions hold gigabytes

jsdom 30.0.1 as a whole runs out of memory at 11 GB while the module is planned (sampled live heap, main ebb6fe0c19,
2027-01-01: 10.4 GB in `acceptPreparedIrProgram`). Two holders:

## The refusal

`AbortBodies` records why a function was refused, and kept the `IrUnsupportedError` itself. V8 keeps with an error the
functions on its stack until someone reads `stack`, and with them all that they had captured: the prepared program.
The record lives until the compile ends, so the program was still there while the backend rewrote the module.

How much depends on `Error.stackTraceLimit`. With Node's 10 frames the function that holds the program may be just
outside. An embedder that asks for more frames, as test runners do, loses the memory.

## The census

`collectNativeStringValueDemands` lists every instruction of both views: 3.0 GB for jsdom. #9506 made it two columns, as
frozen arrays, which take eight bytes a number, and it kept a row object and a path object per buffer.

## Implementation Plan

- `src/ir/control-flow/abort-bodies.ts`: the record holds `code` and `message`, all that is ever read of a refusal.
- `tests/issue-9290-compiler-memory.test.ts` checks a program with a refused function too, with 100 frames.
- `src/ir/program/frozen-list.ts` (new): `FrozenList`, a list that cannot change and is no array, so prepared data may
  hold it, and `NumberColumn`, numbers in one, two or four bytes each.
- `src/ir/program/native-string-value-demands.ts`: the coordinates of occurrences and buffers are such columns; the row
  and the path of a buffer are made when asked for. Readers say `.at(index)` and compare buffers by index.

Quality: one type for what is kept of a refusal, no second record; the three walks over blocks, async plan and async
runtime are one; `unsupported-throws.ts` no longer names the error.

## Test Results

- The new row of the 9290 test fails without the change (22 objects are still reachable) and passes with it.
- A small program for Node with one refused function, `--stack-trace-limit=60`, live heap when the backend starts:
  714 MB before, 479 MB after. The binary is the same.
- Byte identity over 805 programs (three targets): all the same.
- A program of 19.4 MB Wasm (an npm driver, `quick-build`), same bytes: peak live heap 2,153 MB before, 1,963 MB after;
  188.5 s before, 186.6 s after (one run each).
- Three test files of the census failed on main already (12 rows): the optimizer moved the closures and string
  operations they look for into their caller, and a changed cell is now refused by the reservation ledger. They run
  without inlining now and name that refusal.
- A fresh review found that paths of two views nested deeper than about 2,000 were built anew for each question; the
  paths asked for last are kept now, and a test asks 1,200 levels of both views in turn.
