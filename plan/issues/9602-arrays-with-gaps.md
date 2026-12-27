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
| `runtime/wasmgc/values/filling-array-bodies.ts` | `filling` is a window: it begins at the index `first`, holds `count` elements, and grows at least twofold in either direction. An array is filled while its span is at most 1,024 places and 8 more for each element; a place takes 4 bytes, an entry of the table about 60 |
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
| 200,000 elements, always the second of two first | 120 ms | 99 ms |
