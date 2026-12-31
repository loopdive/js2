---
id: 10747
title: "Lists of unknown kind are read by an integer index"
status: done
sprint: current
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: compiler, runtime
language_feature: arrays, loops
goal: performance
related: [9163, 9313, 9598, 9925, 10594, 10723]
origin: "Project lead, 2026-12-26: improve the guesses and the proofs as far as they go."
---

# #10747 — An integer index for lists of unknown kind

## Problem

In `for (let i = 0; i < a.length; i++) s += a[i].x`, with an `a` of unknown kind, `i` stayed an f64, although it is
proven to be an integer. Two things held it there:

- the quick read of an element (`js.object.dense-element`) took the index as an f64 and converted and tested it inside
  the runtime, once per element;
- the slow path beside it takes the index as a number, and one such user kept the whole counter an f64
  (`wide-values.ts`).

Written by hand, reading an element takes 6.2 ns with an f64 index and 0.9 to 1.5 ns with an integer.

## Implementation Plan

1. `js.object.dense-element` takes an i32, as its siblings `dense-unit` and `dense-number` do. The test that the Number is
   an index stands in the IR (`denseElement` in `dynamic-index-operations.ts`, made of the shared `positions`), used by
   `a[i]` and by `for of`. A Number that is no index is passed as -1, which the runtime's unsigned test refuses.
2. A counter that a loop makes an index of, directly or after a constant step (`a[i + 1]`), becomes an i64, also where others take it as a number: they convert it
   (`countsIndex` in `wide-values.ts`).
3. Where the index stays an f64, `convert-indexes.ts` has to know the new form of the test, else it is dearer than the one
   in the runtime: `IndexUses` follows a `select` that takes the i32 only where the test holds, and `indexTestOf` knows
   `f64(i32(x)) == x & i32(x) < length`, for which the existing `testedConversion` is used.

## Acceptance criteria

- The loop counts an integer and converts nothing for the read, on both backends.
- The same answers as node for negative, fractional, huge and NaN indexes, holes, getters, typed arrays and strings.
- No loss for Octane and Acorn.
- Quality: one place that tests an index for this read; the analyses are extended, not copied.

## Result

Fastest of 7 alternating processes, ns per element, 2026-12-31, main 127e9df588, 1,000 elements of a list from
`JSON.parse`, equal answers as V8:

| Loop | WasmGC before | after | linear before | after |
| --- | ---: | ---: | ---: | ---: |
| `if (a[i]) s++` | 7.6 | 5.1 | 6.3 | 3.6 |
| `s += p.x * p.x + p.y * p.y`, `p = a[i]` | 22.2 | 19.3 | 20.7 | 18.1 |
| `a[i] === "s3"` | 21.6 | 17.6 | 20.1 | 18.4 |
| `for (const p of a) s += p.x` | 10.7 | 9.1 | 11.6 | 9.5 |
| `s += a[i].x` | 18.3 | 18.0 | 17.3 | 15.8 |

`a[i + 1]` and `a[++i]` 16.5 to 15.2 and 16.7 to 15.4, `a[i + 1] !== a[i]` 22.3 to 19.3 (WasmGC, 5 processes). A counter
with many float users in the same loop 18.1 to 17.2, in an inner loop 1.27 to 1.26.

- Octane: no change. Acorn on WasmGC: 1 % faster over 14 alternating runs, which is within their noise.
- The module of Acorn grows by 0.1 %.
- test262: a sample of 281 files on loops, arrays and `JSON.parse` passes on the IR path.

What is left of `s += a[i].x` is the read of the field from each object, not the list.
