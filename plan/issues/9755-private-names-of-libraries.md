---
id: 9755
title: "Private fields of the compiler's own libraries keep their values"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
language_feature: classes
goal: ir-full-coverage
sprint: current
related: [8635, 9339, 9530]
---

# #9755: private fields of the compiler's own libraries keep their values

Since #9530 `TextDecoder` keeps the byte order mark (`tests/issue-9339-text-encoding.test.ts`), and any other class with private fields in a
library that the compiler adds to a program can read `undefined` from them.

The analysis of the program (#8948) reads only the program's own files (#8635). `PrivateNames` starts with every private name as fixed and
gives up those whose uses it finds. It finds none in a library, so all of the library's names stayed fixed, and a fixed name that no struct has is
lowered as a missing key.

## Implementation Plan

- `KnownTypes.covers(node)` says whether the analysis has seen the code at a node.
- `PrivateNames.isFixed` asks it. So does `receivesObject` (`sealed-facts.ts`), which had the same gap: it answered yes for a function that
  nothing calls, and so for each function of a library.
- The other facts are found by the node of a use that the analysis has walked, or have an unknown type where it has not.

Acceptance: `tests/issue-9755-private-names-of-libraries.test.ts` and `tests/issue-9339-text-encoding.test.ts` pass, programs without a library
keep their bytes.
