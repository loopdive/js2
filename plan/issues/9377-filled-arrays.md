---
id: 9377
title: "Lay out new Array(n).fill(0) as a vector of numbers"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: arrays
es_edition: multi
goal: performance
related: [8369, 9237, 9238, 9337]
depends_on: [9337]
---

# #9377 — Lay out `new Array(n).fill(0)` as a vector of numbers

`new Array(n).fill(0)` is the usual way to get a table, a sieve or counters. It was a hash table of the realm, 20 to 40
times slower than the vector that `[]` and a loop of pushes become.

## Implementation Plan

- `src/shared/filled-arrays.ts` (new) names the shape: `new Array(n)` or `Array(n)` as the receiver of a `fill`
  with one argument. Before the `fill` the array has holes, so nothing else may see it.
- It counts as an allocation where literals do: `array-element-inference.ts` gives it a group, and
  `source-number-vectors.ts` asks for a length that is a number and for the `Array` of the realm. `fill` itself stays
  the method it was.
- `index-bounds/`: the change `measures` says that the new array has `n` elements.
- `arrays/sized-vector-lowering.ts` (new): the allocation of a `Float64Array` that is a vector, behind the RangeError of
  a length that no array has.
- `checker/element-locals.ts`: TypeScript says `any[]`, whatever is stored. The proof of #9237 that a local holds only
  numbers declares this one `number[]`.
- Quality: no second kind of vector and no copy of `fill`. The evidence an argument gives of the element type now comes
  from the table of methods (`stored`), not from `push` alone.

## What is easy to get wrong

- The value is evaluated after the length: `new Array(k).fill(k += 3)` has the old `k` elements.
- `new Array("4")` has one element.
- `fill(0, 2)` leaves holes.

- `new Array(n).fill(1).slice(2)` has other elements and another length: only `fill`, `reverse` and `sort` answer the
  array they were called on. A review found this one.
- `fill(...[0, 2])` is a `fill` with a start.

## Results

`run(120)`, milliseconds, the best of 16 runs in processes of their own, 2026-12-25, against the branch of #9337:

| program  | V8   | standalone before | standalone | linear before | linear |
| -------- | ---- | ----------------- | ---------- | ------------- | ------ |
| knapsack | 0.48 | 6.16              | 2.01       | 8.05          | 1.05   |
| sieve    | 4.44 | 25.98             | 9.82       | 34.64         | 8.81   |

- The modules are 19 to 27 kB smaller, because the hash table of the realm is no longer needed.
- 451 random programs with filled arrays and tables give the results of V8 on both backends.
- A review with a fresh context found that the length was also taken for what `slice` or `filter` make of the array.
  That is fixed and tested, as are the types the checker declared for such chains. A second one found that a length read
  from an array of the realm (`new Array(a.length)`), a number in a box, did not compile. Fixed and tested too.
- What is left: the elements are doubles, where V8 stores small integers. Whether that is the rest of the gap was not
  examined.
