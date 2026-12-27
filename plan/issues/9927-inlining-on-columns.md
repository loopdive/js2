---
id: 9927
title: "Inlining and the passes on copies change a function in its columns"
status: done
completed: 2026-12-27
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: refactor
area: codegen
goal: performance
parent: 9375
related: [9375, 9908, 9924, 9926]
assignee: "ttraenkler/claude-loops-inlining"
---

# #9927 — Inlining and the passes on copies change a function in its columns

A child of [9375](9375-rebuild-only-what-changed.md), on top of [9926](9926-slots-and-loops-on-columns.md).

## Problem

Inlining rebuilds each caller as objects, and each copied instruction up to five times: once for its operands, once for
its buffers, once for its slot or label, once for its result and once for its site. The next pass then reads the whole
caller into columns again. `scalarizeRecords` collects four maps over every function, although 17 functions of Acorn have
a record that can go (measured 2026-12-27, base 1fd53519a): 72 ms. Inlining takes 130 ms there.

## Implementation Plan

- **`passes/copy-body.ts` (new)** copies the rows of a body into the rows of the caller. The number of a value, a slot or a
  label is looked up in an array or moved by an offset. An instruction gets a new object only where its slot, label,
  site or allocation differs. This is what `inline-small.ts`, `inline-callbacks.ts` and `unfold-recursion.ts` use.
- **`inline-small.ts`** first decides on the untouched caller which calls a copy replaces (`planCopies`), then changes the
  caller in place. So the analyses never see a caller that is half changed. Where a call stands (in a loop, beside one, in
  a buffer that throws) is one byte for each row.
- A body of several blocks (`planInlineCfg`) becomes a function of one block, so the copier knows one form only.
- **`scalar-records.ts`** looks for a record in the columns first and collects facts only if there is one. The facts are
  arrays by value or by row, and the change happens in place.
- **`static-arrays.ts` and `monomorphize.ts`** read and change rows. `tagged-unions.ts` only checks, and becomes one loop
  over the rows. `packed/places.ts` (new) says where a row stands, for records and arrays.
- **`fold-program-constants.ts`** answers no function itself. It keeps its walk over the objects, because the states of a
  suspended function are not in the columns, and skips functions without a write.

Acceptance: the 805 programs of `scripts/prepared-byte-identity.mts` and Acorn on both backends give the same bytes, the
tests of these passes stay as they are (one exception below), no pass of this issue answers new objects to the next one, and what is shared by
two passes exists once.

## State

2026-12-27, on 144acb356 (the passes of [9926](9926-slots-and-loops-on-columns.md) with those of 9924):

- 805 programs with the self-checks on: 0 differ. Acorn: the same module on WasmGC (`85e828dc8592…`) and on linear memory
  (`5874c93be75a…`).
- Time in the passes, one build of Acorn with a timer around each, before and after: inlining 87 and 54 ms,
  `scalarizeRecords` 50 and 21 ms, `staticArrays` 11 and 6 ms, counting instructions 18 and 5 ms. 236,000 instructions are
  read into columns instead of 249,000.
- The whole build takes the same time within what it scatters: 19.8, 19.5, 19.8 s before and 18.0, 19.7, 19.3 s after.
- Two behaviours are new, both on input that Acorn and the programs do not have. An answer is also renamed in a block that
  stands before the one with the call, which used to leave a function that the verifier refuses. An instruction object that
  stands in two places counts as two instructions. So a test of
  `issue-8530-local-records.test.ts` no longer expects that such a function stays as it is.
- Review by a fresh reader: no wrong code in 45,000 random functions for inlining and arrays and 8,450 rounds for the other
  passes, against the old version. Its findings are fixed: `staticArrays` was quadratic in the number of arrays, copies
  worked out the number of their fixed part again, uses in earlier blocks were not renamed, comments named what is gone.
  The random comparison ran once more on the fixed version, with 34,600 functions for inlining, arrays, clones and
  unions, and 3,100 rounds for the others. One function differs, by an instruction object that stands in several places.
