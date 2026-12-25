---
id: 9266
title: "Prepared path: for await over a sync iterator looks constructor up once too rarely"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: low
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
es_edition: ES2018
goal: ir-full-coverage
sprint: current
related: [8333, 8401, 8415]
---

# #9266 — The promises of AsyncFromSyncIteratorContinuation

## Problem

`for-await-of/ticks-with-sync-iter-resolved-promise-and-constructor-lookup.js` (ES2018) logs each Get of
`Promise.prototype.constructor`. §27.1.5.4 takes PromiseResolve of the step's value and answers with a promise that the
loop awaits, which is PromiseResolve again: two lookups for a promise, one for any other value. The frame made one and
none, in the right jobs.

## Implementation Plan

- `fromSyncStep` (`src/ir/async/async-iteration.ts`) takes the value's promise first (`IR_DYN_SYNC_ITERATOR_VALUE`, over
  the existing `promiseResolve`) and then awaits that promise. The await's own lookup stands for the one on the result
  object's promise, which no program can reach.
- What stays different: the second lookup has the value's promise as `this`, and a step that throws before its value
  makes none.

## Acceptance criteria

- The file passes and no control file is lost; the number and order of jobs stay the same.

## Result

- The file passes. 130 control files (`for await`, `yield*`, `Array.fromAsync`, sync iterators in async generators): the one
  that fails (`let-block-with-newline.js`) fails on main too and passes with #9200.
- `tests/issue-9266-async-from-sync.test.ts` compares lookups and jobs with Node.
