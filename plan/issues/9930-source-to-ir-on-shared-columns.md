---
id: 9930
title: "The steps from source to IR work on the shared columns, and reading a function into them costs a fifth less"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: refactor
area: codegen
goal: performance
parent: 9375
related: [9375, 9853, 9868, 9908]
assignee: "ttraenkler/claude-source-buffer"
---

# #9930 — The steps from source to IR work on the shared columns

A child of [9375](9375-rebuild-only-what-changed.md), on top of [9908](9908-functions-on-shared-columns.md): piece 2 of the
migration, from the syntax tree to the first pass of the optimizer.

## Problem

Measured on Acorn, 2026-12-27, commit 1fd53519a, Node 22, 4 cores. Reading functions into columns takes 0.75 s of the
first build in a process: 2,077 readings of 696,000 instructions, 173,000 of which are new objects.

| Reading | Instructions | ms |
| --- | --: | --: |
| what the lowering built | 42,700 | 153 |
| what the legalization of dynamic values made of it, asked for by the first optimizer pass | 130,400 | 214 |
| all later ones, behind passes that still work on objects | 523,000 | 384 |

- Half of it goes to one question: which number has the fixed part of this instruction? The answer was a text of all fields
  and a look into a map of texts.
- Every instruction names its types and functions with objects of its own: 73,800 are written out as JSON, 1,774 differ.
- The legalization looks for the dynamic value by walking through every object of a function, three times.
- Steps that only replace calls (`retargetCalls`, `dropUnreadSourceTexts`) make a new function, which is read again.

## Implementation Plan

- `FixedParts.numberOf`: the key of a part is a list of numbers, two for each field, in the `ValueNumbers` that value reuse
  has already. Its buckets grow with the entries.
- `readFunction` takes the room from the lengths of the blocks and does not walk through the function first.
- `irVal` (for a plain kind and for the Boolean), `irDynamic`, `irString`, `irBoolean` and `irIntrinsicFuncRef` answer
  one object for each content. Modules with constants of their own (`from-ast.ts` and others) still write `{ kind: "string" }`.
- Two flags of a fixed part say whether it names the dynamic value and whether it is an operation of the JS dialect.
  `mentionsDynamicDialect` and `functionNamesDynamic` read them.
- `replaceCalls` changes the columns in place, so the function behind it keeps them.
- The legalization makes the list of built-ins that cannot be constructed when a `new` first asks for it.
- The builder fills the columns while it lowers: only if that measures faster (see below).

Quality: no second table of lists of numbers, one way to give an instruction its operands, one object for the string and
the Boolean type instead of the copies in `builder.ts`, `boolean-brand.ts` and `dynamic-value-types.ts`.

## Acceptance criteria

- The same bytes for the 805 programs of `scripts/prepared-byte-identity.mts` and for Acorn.
- The same number for every instruction as with texts.
- Reading takes less time in an Acorn build.

## Result

- 805 programs, compared with the merged foundation (15f11367e), with the self-checks on: 0 differ. Acorn: the same
  module (sha256 `85e828dc8592…`).
- All 173,168 instructions of an Acorn build have the same number as with texts.
- Three processes each, in turns, two builds in each process, same machine (shared, so times scatter), 2026-12-27:

| | build | reading, ms | whole build, s | processor time, s |
| --- | --- | --- | --- | --- |
| before (15f11367e) | first | 896, 891, 958 | 31.7, 29.3, 32.1 | 49.6, 47.0, 50.2 |
| after (d3f34859c) | first | 735, 746, 739 | 32.3, 30.9, 31.0 | 51.3, 49.5, 49.7 |
| before | second | 889, 889, 1059 | 28.4, 31.1, 28.3 | 40.5, 45.2, 42.2 |
| after | second | 788, 788, 678 | 27.2, 28.0, 30.0 | 40.5, 43.1, 44.0 |

  Reading: 0.93 s before, 0.75 s after, a fifth less. The whole build does not get measurably faster.
- Room for the rows from the lengths of the blocks, from `valueCount` or by counting first: no difference beyond the
  scatter (500 to 600 ms for all readings alone).
- The programs above take the Prepared path. With `ir: false`, where the IR sees class shapes that refer to themselves, the
  review found an endless recursion in `containsDynamic`; it is fixed and has a test.
- `assertNoDynamicValues` still walks through the whole function: it checks what the steps before it claim, async states
  included, so it does not ask the columns.

### Tried and dropped: the builder writes the columns

`pushInstr` gave each instruction its row at once, and `finish` handed the columns in as the reading of the function. It
gave the right columns, but reading took 834 to 979 ms per build instead of 740 to 860 ms (three processes each). As long
as the lowering makes the objects too, writing a row early saves nothing, and the number of a fixed part has to be found
either way.

So the builder should write columns only when it makes no objects any more. For that the legalization has to stop asking for
them: its algorithms (about 200 modules under `src/ir/program/`) take and answer instructions as objects.

### What is left between source and optimizer

Of the 1.9 s that lowering and legalization take, reading was 0.3 s. The rest is walking through the syntax tree and
asking about it, and the algorithms of the legalization. The buffer does not make those faster.
