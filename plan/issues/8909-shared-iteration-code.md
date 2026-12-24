---
id: 8909
title: "Prepared IR path: a program's spreads and iterations share their code"
status: done
completed: 2026-12-24
assignee: ttraenkler/session-temporal
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: refactor
area: ir
language_feature: iteration
goal: ir-full-coverage
sprint: current
related: [8097, 8316, 8337, 8908]
---

# #8909 — A program's spreads and iterations share their code

## Problem

A test that names `Temporal` compiles to 2 MB with `temporalHelpers.js` (#8908). Two reasons stand in the emitted code:

- Each argument list with a spread writes the whole iteration at the call: 1,802 bytes for each `f(...args)`.
- A consumer of an iterable (`forEachIterated`: Set, Map, Promise combinators, spread) writes its loop once for every
  way GetIterator finds an iterator, so the same loop stands up to ten times in one function.

## Implementation Plan

Target structure:

- `src/ir/arrays/array-accumulation.ts` (new): the one lowering of a list with a spread. Array literals, calls and
  constructions use it; the two copies in `prepared-array-literal.ts` and `spread-arguments.ts` go.
- `ARRAY_SPREAD_HELPER` becomes a call of one shared function per program, `__append_iterated`, by the existing
  mechanism (`shared-function-family.ts`, `liftSharedFunctions`). A shared function may name the types of its
  parameters, because the index is a number.
- `forEachIterated` moves from `dynamic-for-of.ts` to `dynamic-iterator-record.ts` and uses that module's record:
  GetIterator writes family, iterator and `next` to slots, then one loop per family of iterators follows.

Accepted when values, order and closing agree with node for every kind of iterable, no sampled test262 file changes,
runtime is not slower, and a review finds no duplicated or misplaced code.

## Result (2026-12-24, against main 94ce923c9)

| | before | after |
| --- | --- | --- |
| one more `f(...args)` | 1,802 bytes | 108 bytes |
| a Temporal test with `temporalHelpers.js` | 2.01 MB | 1.83 MB |
| its compile time (CPU) | 30 s | 28 s |

- 500 test262 files about iteration, drawn at random from those that passed in run 51482961439: all pass.
- Time of small loops, median of 7, before and after: 200,000 `[...a, i]` 37 and 39 ms; 200,000 `f(...a)` 55 and
  51 ms; 100,000 `new Set(a)` 46 and 42 ms; 50,000 `[...g()]` 24 and 22 ms; ten spreads of 100,000 elements 20 and
  20 ms.

## Review (2026-12-24)

A fresh-context review compared about 75 programs with node and found no wrong behaviour that main does not have too.
Its quality findings:

- Fixed: a program with only `[...'ab']` grew from 46 to 75 KB, because the shared function serves every kind. A known
  primitive is now iterated in place (45 KB).
- Fixed: the record's slots were allocated in two places and read in four; `recordSlots` and `readRecord` do it now.
- Fixed: `iterationArray` had one caller left and is the function `arrayRest`; stale comments.
- Kept: `forEachIterated` counts its families while GetIterator is written. The program's families would add loops
  nothing reaches; the comment says so.

After these fixes 300 more test262 files (destructuring, `yield*`, collections, Promise combinators, spread) pass.

## Left

`Array.from`, `%TypedArray%.from` and the TypedArray constructor still write their loop once per way to an iterator
(`ValueLoop`).
