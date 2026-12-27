---
id: 9861
title: "A program on a compiled library does not translate js2's own library functions again"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: medium
horizon: s
feasibility: easy
task_type: performance
area: ir, backend
goal: ir-full-coverage
sprint: current
parent: 8635
related: [8635, 8710, 9234, 9482]
---

# Functions that no program can change are made again for each program

A program on a compiled library fills the runtime again and compares each body with the library's (#8710). In a fresh
process that takes about 0.75 of the 3.1 s of `console.log({ a: 1 })`. Half of it (0.35 s) is one step: the functions of
`src/stdlib` that the compiler translates itself (`native-library-rows.ts`).

Their text is the compiler's, and a stored library belongs to one compiler. Besides the text, a body depends only on the
handles of the functions it calls and on two types of strings, which the program's claims compare already.

## Implementation Plan

- `HeldResources.settlesUnmade` and `PhysicalModuleReservations.fillsFromLibrary`: a function the library carries counts as
  filled without a body.
- `libraryHelper` and `libraryRow` mark their rows `isLibraryText`. The one place that fills them asks before it makes a
  body.
- With the self-checks on (all tests), every body is still made and compared.

Not done, by measurement: the other bodies take about 0.15 s in a warm process, and many of them do depend on the program
(such as on its largest number of parameters), so leaving them out would need a proof for each.

Acceptance criteria

- The same bytes with and without the self-checks.
- Quality: one mark, asked in the one function that fills these rows.

## Result

2026-12-26, main 611d14cef1, Node 24, 4 cores, `console.log({ a: 1 })` on the stored console library:

| | before | after |
|---|---|---|
| fresh process, median of 4 | 3.54 s | 3.20 s |
| warm process | 1.57 s | 1.49 s |

Four printing programs have the same bytes with every body made and compared as without.

`tests/issue-9861-library-functions-made-once.test.ts`.
