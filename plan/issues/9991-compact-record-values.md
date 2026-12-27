---
id: 9991
title: "`Object.values` builds the property table of every compact record it lists"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: codegen
language_feature: Object.values
goal: performance
related: [7983, 9912, 9968]
---

# #9991 — The values of a compact record without its property table

## Problem

After #9968 a walk over Acorn's tree by `Object.values` spends most of what is left on something else. Acorn's nodes are
compact records (#7983): a shape with the keys and the values in fields. The list of values reads the property table,
which such a record does not have, so the first list builds it: 32 places, one entry object per property. The record is
an ordinary object from then on, and all later reads of it search the table.

## Implementation Plan

- The gathering of the values in `src/runtime/wasmgc/values/plain-own-values.ts` becomes a function of its own,
  `buildPlainOwnElements`, a helper of the row `js.object.try-own-values`. The row makes the array over its answer.
- `src/backend/wasmgc/program/compact-record-values.ts` puts the answer for a live record in front of this helper, like
  the reads and writes of records do for theirs: the fields in the order of their slots, no table. It reuses
  `guardLiveRecord` and `loadValue`.
- Index keys come before all names in the list. The shapes admit only literals of the program, and now none that is an
  array index, so the order of the slots is the order of the list.
- The exact test for an index key moves to `src/shared/contracts/array-index.ts`, where the backend can use it.
- Wide records (#9448) keep building their table. Their keys can be any text, and Acorn has none of them once #9912 is
  in.

Acceptance: same answers as Node for records of up to nine fields and beyond, changed before and after a list; the test
notices a wrong field; no second copy of the guard or of the way from the values to the array.

## Result

Acorn's text bundled by esbuild, V8 (Node 25), 20 rounds, three runs of each build in turn, 2026-12-27, both builds
with #9912:

| ms | before | after |
| --- | --- | --- |
| all 20 walks | 835 to 891 | 663 to 669 |
| the first walk | 67 to 72 | 41 to 51 |

The module grows by 298 bytes of 2.19 MB.

Tests: `tests/issue-9991-compact-record-values.test.ts`. A field read from the wrong slot, put in on purpose, failed
24 of the 34. No program reached a shape with an index key, also without the new condition.
