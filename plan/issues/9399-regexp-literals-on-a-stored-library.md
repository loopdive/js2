---
id: 9399
title: "Programs on a stored library compile again where one has RegExp literals"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: codegen
language_feature: regexp
goal: npm-library-support
related: [8549, 8635, 8988]
---

# #9399: RegExp literals on a stored library

## Problem

Since #8988 a RegExp literal's pattern is a function of its own, and the one search of the runtime calls it by its number.
A stored library (#8635) and a program on it have different literals, so their searches differ, and the program was
refused: `image lacks native-realm:regexp-vm:search`. 11 of 13 cases of
`tests/issue-8635-program-on-compiled-library.test.ts` failed on main `ab37bbb963`. The two pull requests had not met in
one merge queue run.

## Implementation Plan

- `selectNativeValueResources` is the one place that hands literals to the backend. It marks them `isInterpreted` in a
  program with the whole runtime: a library, or a program on one.
- `directPatternSteps` answers that such a literal gets no function. The search, the literal's stored program and the
  matchers all ask it already, so nothing else changes.
- The function that makes a long table (#8969) belongs to the program, as the table does.

Acceptance: the tests of #8635 and #8988 pass; every other program keeps its bytes.

## Result

- `tests/issue-8635-program-on-compiled-library.test.ts`: 13 of 13, with new cases for literals in both the library and the
  program, and for a long one.
- `tests/issue-8988-direct-regexp-matchers.test.ts` passes, and the 805 programs of `scripts/prepared-byte-identity.mts`
  have the same bytes as on main `ab37bbb963`.
- A literal of over 8,192 words in a program on a stored library was refused since #8969; it compiles now.
- The patterns of a library and of a program on it run in the interpreter, as before #8988: one timing of `/\w+/g` over 20
  strings of 160,000 units gave 440 ms, against 215 ms for the two compiled together. A function for each would need an
  indirect call from the library's search.
