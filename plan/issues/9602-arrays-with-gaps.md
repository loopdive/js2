---
id: 9602
title: "An array with a gap beyond index 127 moves into the hash table for good"
status: done
completed: 2026-12-27
sprint: current
created: 2026-12-25
updated: 2026-12-25
assignee: ttraenkler/typescript-compile
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: runtime
language_feature: arrays
goal: performance
related: [8946, 8536, 9133, 9313, 9360]
---

# #9602 — Arrays with gaps

## Problem

Found in profiles of the compiled TypeScript 5.9.3 compiler (`scripts/typescript-compiler/run.mts checker`), 2026-12-25:
`nodeLinks[getNodeId(node)] ??= new NodeLinks()`. The ids grow and only some of them get an entry. An array with an index
beyond 127 and a gap moved into the hash table for good (#8946 filled only short arrays). `getNodeLinks` and
`getSymbolLinks` took 126 ms of a round of 2,300 ms.

## Implementation Plan

| Module | Change |
|---|---|
| `runtime/wasmgc/values/filling-array-bodies.ts` | `filling` is a window: it begins at the index `first`, holds `count` elements, and grows at least twofold in either direction. An array is filled while its span is at most 128 places and 8 more for each element; a place takes 4 bytes, an entry of the table about 60 |
| `dense-array-bodies.ts` | `first` and `count` instead of `holes`; `requireFillingElement` moves the index into the window, once for all readers |
| `index-operation-bodies.ts` | a hole answers `undefined` at once while no prototype holds an index; `in` asks a filling array too |

An array begins to fill only if it holds no null, which takes a look at every element. So an array of more than 128
elements does it only once it has twice as many as when it last became dense: `a[i + 1] = x; a[i] = x` in a loop stays
linear.

Acceptance: the same answers as Node (`tests/issue-9602-arrays-with-gaps.test.ts`, #8946 and #8536 unchanged), tables by
growing ids faster, no pattern slower.

## Result

Measured 2026-12-27, 4-core cloud machine, Node 22, best of 4, arrays that the compiler knows nothing about:

| program | before | now |
|---|---|---|
| a table of 100,000 entries, each seventh id, read 5 times | 312 ms | 30 ms |

A second table, one run each of this branch and its base, minimum of 4, in ms. The programs are the reviewer's, chosen to
make the change slower:

| program | before | now |
|---|---|---|
| 200,000 elements, from the last to the first | 102 | 4 |
| ids from 5,000,000 on in steps of 3 | 413 | 19 |
| 100,000 arrays with the indices 0 and 130 | 29 | 14 |
| a million reads of a hole | 41 | 11 |
| 200,000 elements, always the second of two first | 131 | 131 |
| 20,000 arrays with the indices 0, 1000 and 1001, kept | 17 | 17 |
| 50,000 arrays with the indices 0 and 300, kept | 29 | 36, and 44 in another run |
| 50,000 entries in steps of 20 | 23 | 26 |
| 100,000 reads of a hole while `Array.prototype` has an index | 3.7 | 5.0 |

The compiled TypeScript compiler answers its 7 test programs as Node does. With #9360 below it, a round takes 1.13 s
instead of 1.41 s; this step alone is worth about 0.15 s.

## Review

A reviewer with fresh context compared 766 programs with Node and found no wrong answer. Fixed:

- The span allowed 1,024 places without elements, which made many short arrays with two elements far apart up to 22 times
  slower. It is 128 now, and a test covers the limit.
- The locals come from `localSlotTable`; `minimum` moved to `emit-idioms.ts` and `maximum` joined it, instead of a third
  helper; `readHole` is a function of its own; three comments were out of date.

Not changed: a write that starts to fill asks `indexFreeChain` twice. Asked only before the element test, every write over
an element of a filling array would pay for it.
