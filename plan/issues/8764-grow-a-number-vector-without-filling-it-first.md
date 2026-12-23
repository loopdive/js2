---
id: 8764
title: "A number vector that grows is not filled with holes first"
status: ready
sprint: current
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: performance
area: runtime
language_feature: arrays
es_edition: multi
goal: performance
# Not on main yet, and needed first: 8369, 8666 (their PRs).
related: [8379]
assignee: "ttraenkler/claude-linear-neutral"
origin: "Measured for #8666; project lead, 2026-12-22: arrays and number loops close to V8 or faster"
---

# #8764 — A number vector that grows is not filled with holes first

## Problem

`buildVectorGrowStoreBody` (`src/runtime/wasmgc/values/vector-grow-store.ts`) makes the larger data with `sequence.new`, which
stores a hole in every element, and then copies the old elements over the first half. The gap between the length and the index is
filled once more afterwards. So each element is written twice before the program stores it.

Measured by hand in the text format on 2026-12-23, 100,000 pushes into a vector without room, ms for 10^6 pushes: linear memory
2.57 today and 1.59 without the holes, WasmGC the same (engines zero new memory themselves).

This helps every `push` whose number is not known when the vector is made: `while` loops, `i < n`, pushes behind a condition.

## Implementation Plan

1. **Who relies on the holes.** The number vectors (#8369) never show an element behind their length, and the gap is filled at the
   store, so the vector with room of #8666 starts without holes already. The ordinary pipeline may read behind the length after
   `length = n`; it keeps its holes. List every caller with its reason in this file before the change.
2. **The body.** Where the holes are not needed: `sequence.new_default`, copy, fill the gap `[length, index)` only. No second
   helper: the difference is one field of `VectorGrowStoreGapFill`.
3. **Linear memory** gets fresh memory that is zero, so `sequence.new_default` needs no store there. Check that it does none.

### Acceptance

- Linear: fills without room at least 1.3 times as fast. WasmGC: not slower, no module larger.
- Random programs with stores behind the end, `length`, `pop` and `push` agree with JavaScript on both backends.
- A mistake in the gap (one element short, one too many) fails a test.
