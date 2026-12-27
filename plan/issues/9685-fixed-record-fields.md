---
id: 9685
title: "Prepared path: the keys that a program names most have a field of their own in wide records"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: compiler
goal: performance
related: [9296, 9448, 9496, 9525, 9597, 9673]
---

# #9685: fixed fields for wide records

## Problem

TypeScript's nodes are wide records: a shape and an array of values (#9448). An access with a remembered place (#9496, #9525)
still loads the record's shape, compares it with the place, loads the array, tests the bounds and loads the value. V8 needs a
comparison and a load. In TypeScript's scan, parse and bind (2026-12-26, no inlining) reads of wide records took 92 of 943 ms.
Of 7.4 million accesses per round 2.7 million are `kind`; ten keys have about 80 % of them.

## Implementation Plan

Every wide record has `FIXED` fields after its shape and its array. The same key has the same field in every record, so an
access needs no shape: a type test, a load and a null test. Null means that the general access has to find out (key absent,
value null, object no longer wide).

| Module | Change |
|---|---|
| `wide-record-layout.ts` | the fields; a slot below `FIXED` is a field, any other one is a row of the array; `__wide_load` and `__wide_store` take a slot |
| `wide-record-shapes.ts` | a shape gives each key its slot; the list of the fixed keys is a global |
| `wide-record-fixed-fields.ts` (new) | chooses the keys; makes the accesses that ask the field first |
| `wide-record-places.ts`, `wide-record-key-reads.ts`, `wide-record-key-writes.ts` | places remember rows, so only keys of the array; `usePlaces` tells which key has how many accesses |
| `wide-records.ts`, `string-method-cells.ts` | the steps in order; the shared search for literal keys |
| `wide-record-runs.ts`, `wide-record-fills.ts` | finding the runs is apart from filling them; a constructor of fixed keys makes no array |

All in `src/backend/wasmgc/program/`. Which keys: those that a constructor assigns, then other written keys, each with the most
accesses in the program text first.

Acceptance: every row of `tests/issue-9685-fixed-record-fields.test.ts` agrees with node; the tests of #9448, #9496, #9525,
#9597 and #9683 stay green; Octane and Acorn do not get slower. Code quality: what a slot means
(field or row) is chosen by `wideStep` and asked through `hasRow` and `rowOf`; reads and writes of a field share one function.

## Result

2026-12-26, 4-core cloud box, Node 25.9, TypeScript's scan, parse and bind, sum of the best time per input, builds in turns.
The base has PR 9356, PR 9394, #9360, #9597, #9614 and #9683; the other builds have #9673 as well (about 2 % by itself).

| Build | Run 1 | Run 2 | Run 3 | Run 4 |
|---|---|---|---|---|
| base | 581 | 632 | 581 | 658 |
| 12 fields, chosen by accesses only | 542 | 621 | | |
| 12 fields, constructor keys first | | 631 | | |
| 18 fields, constructor keys first | | 615 | 552 | 634 |
| 18 fields, after the review | | | 574 | 633 |

Four or five processes for each build and run. The final build against the base, mean of the ten processes of runs 3 and 4: 662
to 643 ms, 3 % with #9673. That is within the noise between processes (3 to 5 %), but the final build had the better best time
in both runs. In the profile the reads of wide records went from 92 to 54 ms, the field reads and writes that replace them take
about 30.

Tried and dropped: a memory for absent keys (755 against 757 ms), because the slow reads were not of absent keys.

`check:speed` against `claude/array-places`: Acorn, crypto, richards, deltablue, raytrace, navier-stokes and splay between 1.09
times as fast and 1.02 times as long.

Costs: every wide record has 18 more references (72 bytes), also one that needs none of them. An array of values is smaller or
missing in return. In the profile the collector went from 31 to 37 ms. A program has one filler for each combination of
fields that its constructors assign, not one for each width.

## Review

An independent review (2026-12-26, fresh context, diff and plan) compared random and targeted programs with node and found no
wrong result and no trap. Done after it:

- The room that the arrays of earlier objects needed was lost when a constructor starts with a fixed key, because it was kept at
  the first key and the array is made at the first row. It is kept at the shape that gives the first row now, and a fill reads it
  there.
- The list of the keys of a shape held the fixed keys too, which nobody reads. It has the rows only, a fixed key shares the
  list of its parent, and places remember rows.
- Fillers have distinct names and share their types; `hasRow` and `rowOf` replace the spread tests of `FIXED`; comments and names.

Not taken: a wrapper for the global of the fixed keys (one index with one meaning, named `list` where it is passed).
