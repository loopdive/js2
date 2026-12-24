---
id: 9148
title: "IR: an index that may be undefined or NaN makes its typed array a general object"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
complexity: M
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: typed-arrays
es_edition: multi
goal: performance
related: [8886, 8993, 9049, 9107, 9121]
assignee: "ttraenkler/claude-glorp"
origin: "Project lead, 2026-12-24: find out why js2 is slow on the programs of github.com/wasm-fyi/glorp, and improve it"
---

# #9148 — Values that may be `undefined` and may be NaN

## Problem

A typed array of a module is memory of numbers if every use of it is proven (#8886). A missing element is then read as
NaN (#8993). As a key the two differ: `X[undefined] = 1` creates a property and `X[NaN] = 1` does nothing. So a key that
may be missing *and* may be NaN for another reason made the array a general object, and with it every array that reads
its keys out of it. Three of the 198 glorp programs still did this (2026-12-24, main 0e45c2630):

```js
cell = queue[i]; let neighbor = cell; if (x > 0) neighbor = cell - 1; accessible[neighbor] = 1   voxel-interior-surface
const slot = next[target]; edge[slot] = e; next[target] = slot + 1                              dependency-cycle-index
size[a] = size[a] + size[b]; … size[b] == size[a]                                                terrain-components
```

## Implementation Plan

Only the value has to say which of the two it is, not the array. Where its user tells them apart it stays the dynamic
value, which the read of an element already can answer (`missing: "undefined"`), and the array stays memory.

| Step | Where |
|---|---|
| A key, or a value stored into the property "undefined", is no plain number for its user if it may be both | `isConsumedAsNumber` in `src/ir/dynamic/number-consumers.ts` |
| A key may be a number or missing (`isNumberOrMissing`): the proof of numbers, asked a second time with reads that may answer `undefined` | `source-number-vectors.ts`, `isProvenUse` in `source-number-buffers.ts` |
| The property says whether it is `undefined`, beside its number, so any user may read it | `undefined-property.ts`, `missingOf` in `src/ir/arrays/number-buffer-lowering.ts` |
| A dynamic key is unboxed | `elementOf` in `number-buffer-lowering.ts` |

Quality: no new module, no second kind of access. Two refusals of `isProvenProperty` go away. The check that a key is a
number moves from the shared `lowerElementKey` to `lowerElementIndex`, whose callers alone need it.

## Acceptance criteria

- The three programs keep their arrays in memory and answer what JavaScript does, on both backends.
- `X[undefined]`, `X[NaN]`, a property that is NaN and one that is `undefined` stay apart.
- Keys and stored values that may be anything else keep the general object.

## Result

