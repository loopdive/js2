---
id: 11090
title: "Storing a number into a row makes a loop look up the rows of the table again"
status: done
created: 2027-01-02
completed: 2027-01-02
priority: high
feasibility: easy
reasoning_effort: low
task_type: performance
area: ir
language_feature: arrays
goal: performance
related: [9051, 10111, 11006]
---
# #11090 — The memory of elements

    for (let j = k + 1; j < n; j++) a[i][j] -= f * a[k][j];

The table `a` is an array of references, its rows are arrays of numbers. All elements counted as one kind of memory, so the
store into `a[i][j]` might have changed `a[i]` and `a[k]`, and each pass looked both up again.

## Implementation Plan

An array keeps its numbers and its references in memory of different types, in both backends. So the one kind
`vector elements` (`src/ir/core/call-effects.ts`) becomes two, `vector numbers` and `vector references`. The builder knows
the type of an element and writes the kind on the access; `effects.ts` reads it there, as it reads the name of a field.

Every pass that asks for conflicts gets the finer answer: the copies of loops (#10111, #11006), value numbering, and the
effects that a call carries. No new pass and no new analysis.

Requirements:

- a table program that stores numbers reads its rows once per inner loop, and none is slower;
- the store of a row, also through a call, still counts for the rows;
- random programs answer what Node does, on both backends;
- the middle layer does not grow.

## Result

ms per run, best of up to 60, two runs of each in turn, Node 22, one machine, 2027-01-02, main d2e2cfad18 and with this change:

| Program | V8 | WasmGC | linear memory |
| --- | --- | --- | --- |
| elimination, 100 x 100 | 0.65 | 1.01 to 1.34 → 0.43 | 0.84 → 0.46 |
| longest common subsequence | 12.0 | 9.0 to 11.0 → 7.2 to 9.0 | 9.2 → 8.4 |
| life, matrix product | 3.6, 3.5 | no clear change | no clear change |
| all shortest paths | 2.3 | same bytes | same bytes |

The reviewer's programs agree: elimination in four spellings (`for`, `while`, counting down, a table in a field of a class)
takes about half the time. Spelled with helper functions `at` and `put` it gains nothing.

Cost: an inner loop that nearly always makes no turn gets the copy of #10111 too, with its tests in front. One such program
takes 16 % longer on WasmGC (13.9 → 16.0 ms, 0.3 ns per loop). With one turn per loop it is twice as fast as before.

`src/ir/propagate.ts` pays for the new lines: `makeUnion` already did what `join` and `extendUnion` did in front of it. The
results are the same for all 35,913 joins of its 184 reachable states.

What is left: a store in an `if` inside the loop (shortest paths), and a store that the same turn reads again (knapsack).
