---
id: 9978
title: "IR: fill with a range and set make a typed array a general object"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
complexity: S
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: typed-arrays
es_edition: multi
goal: performance
related: [8886, 8993, 9091, 9107, 9494]
assignee: "ttraenkler/faster-equivalents"
origin: "Project lead, 2026-12-27: transform code into something that does the same more efficiently"
---

# #9978 — `fill` with a range and `set` keep typed arrays fast

## Problem

A typed array is plain memory of numbers (#8886, #9091) only while every use is one the proof knows. `x.fill(v)` is,
`x.fill(v, from, to)` and `x.set(y)` are not: one such call makes the arrays general objects of the realm. Whoever
replaces a loop by the built-in method, as V8 rewards, gets a program that is 4 to 7 times slower and has 80 KB instead
of 1 KB.

## Implementation Plan

| Step | Where |
|---|---|
| Recognize the statements `array.fill(value, start, end)` and `array.set(source, offset)` | `writeStatement` and `copyTarget` in `src/ir/arrays/typed-array-uses.ts`, instead of `fillStatement` |
| Prove them: the places are numbers or missing elements, the source of a `set` is memory of numbers too. The proofs of source and target rest on each other, in the fixpoint that is there | `source-number-buffers.ts`; `number-parameters.ts` for the property "undefined" |
| `set` and what it copies keep the places of the array in their group | `typed-array-flow.ts` |
| Lower both to a loop over the places | new `src/ir/arrays/number-buffer-writes.ts`, to which `lowerNumberBufferFill` moves |

Reused: the relative range of `fill` on number vectors (`vector-method-lowering.ts`) becomes `emitRelativeRange` in
`array-methods/relative-index.ts`, for both. The load of an element with its sign moves out of `elementOf` to
`number-memory-access.ts`, for both.

**Acceptance:** every program answers what the JS engine does; the arrays need nothing of the realm unless a copy may not
fit; no other program changes; no second recognizer or range computation.

**Not here:** one bulk instruction instead of the loop (a change of its own, which also serves loops written by hand);
`subarray`, `slice`, `copyWithin`, `indexOf` `set` of an array literal and a place written `undefined` still make general objects.

## Result

Median ms of three programs whose loops were replaced by `fill` and `set`, 2026-12-27, head be71ba277, shared 4-core
cloud machine, Node 22.24.0, all versions in turn in one process:

| Program | wasmgc before | wasmgc now | with loops | linear before | linear now | with loops | V8 |
|---|---|---|---|---|---|---|---|
| http-range-coalesce | 36.7 | 12.4 | 9.5 | 44.2 | 8.8 | 9.0 | 5.0 |
| expiring-range-leases | 37.5 | 8.0 | 7.1 | 39.2 | 7.5 | 6.4 | 8.0 |
| rc-grid-transient | 150.1 | 23.0 | 23.0 | 144.5 | 22.3 | 22.9 | 18.3 |

Optimized size: 75 to 109 KB before, 1 to 12 KB now.

## Checks

- `tests/issue-9978-typed-array-range-writes.test.ts` on both backends, against the JS engine. On the base the tests that
  want plain memory fail.
- 805 programs of the byte-identity corpus: no difference from the base. 503 tests of #8886, #8993, #9091, #9107, #9148
  and #9472 pass.

## Review

One review by an agent with fresh context, about 110 programs by hand and 240 random ones on both backends: no wrong
answer. Verdict on quality NO, all fixed: two tests did not protect the proof in `number-parameters.ts`; a fixpoint in
`typed-array-flow.ts` repeated what `source-number-buffers.ts` proves and is gone; value ids were tested for truth. The
fixes had no second review. A program with `set(null)`, `set(5)` and `fill()` traps, on the base as well.
