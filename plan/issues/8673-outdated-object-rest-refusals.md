---
id: 8673
title: "Three root tests still expect object rest elements to be refused"
status: done
completed: 2026-12-23
created: 2026-12-23
updated: 2026-12-23
priority: high
feasibility: easy
reasoning_effort: low
horizon: s
sprint: Current
task_type: bugfix
area: testing
language_feature: destructuring
goal: ir-full-coverage
es_edition: ES2018
related: [7928, 7953, 7961, 8334, 8544]
---

# #8673 -- three root tests still expect object rest elements to be refused

## Problem

#8334 compiles object rest elements (`var { a, ...r } = o`). Three root tests on main still expect the refusal. The
merge queue runs a root test only for a PR that changes the file, so the first such PR is thrown out for a row it did
not write (PR 8421 on 2026-12-23, for the same kind of row in `issue-8159`).

## Implementation Plan

- Drop the refusal where `tests/issue-8334-copy-data-properties.test.ts` covers the program: rest elements in
  declarations inside functions.
- Turn it into an agreement row with node where it does not: a nested rest element in a setter's parameter pattern.
- Tests only.

Acceptance: each of the three files passes alone on current main; no row that checks another refusal is lost.

## Result

| File | Row | Now |
| --- | --- | --- |
| `tests/issue-7928-prepared-dynamic-binding-patterns.test.ts` | `var { ...r } = o` in a function | dropped, #8334's test has it |
| `tests/issue-7953-prepared-pattern-positions.test.ts` | `var { a, ...r } = o` in a function | dropped, #8334's test has it |
| `tests/issue-7961-prepared-class-elements.test.ts` | `set v({ a: { ...b } })` | runs and answers as node |

Main 1d40c418b2 with this change, each file alone (2026-12-23): 7 of 7, 7 of 7 and 20 of 20 pass.
