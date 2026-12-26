---
id: 9400
title: "Loop counters up to the length of a proven array are integers"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8891, 9115, 9151, 9383]
depends_on: [9383]
assignee: "ttraenkler/claude-unproven-types"
---

# Loop counters up to the length of a proven array are integers

## Problem

```js
const n = bodies.length;
for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) use(bodies[i], bodies[j]);
```

`i` and `j` stay f64, and each read of an element converts its key to an i32 and back to compare. The pass that computes
integers as i32 ([8891](8891-integers-computed-as-32-bit-words.md)) knows the length of a Wasm array. A proven array ([9115](9115-proven-number-arrays.md)) may have a
second part for elements without a dense index, and what that part says of its length counted as any number.

## Implementation Plan

A length is a uint32. `ProvenArray.length` says so with `>>> 0` on the length of the second part, an operator that the
range analysis already knows. No new operation, and no change where an array has no second part.

## Result

- Planets as objects in an array, nested loops as above: 3.58 to 1.23 ms, V8 1.21 (best of 9, WasmGC, a machine with other work).
- `tests/issue-9400-array-length-counters.test.ts`: pairs, lengths past 31 bits, the greatest length and past it, and arithmetic with such lengths.
