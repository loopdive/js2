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
