---
id: 10852
title: "A TypeScript function that only Python calls keeps its function object"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: xs
complexity: XS
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ir
language_feature: functions
goal: performance
sprint: current
related: [10795, 9504, 9520, 9872]
assignee: "ttraenkler/claude-octane"
layer-budget-allow-middle:
  count: 5
  reason: "2027-01-01: the question whether calls in a replaced body count is new to idle-objects.ts; it reuses functionAround and replacesBody"
---

# A TypeScript function that only Python calls keeps its function object

## Problem

Since #10795 a function object that nothing runs has no code. A function that an imported Python module calls counted as
one, and the call trapped (`tests/issue-9872-shared-python-lists.test.ts`, "TypeScript that Python calls can change its array
meanwhile", on standalone and linear). Found by the thread that owns the Python import.

The module that stands for the Python file has a function for each such call (`$x0`), and `$exits` calls all of them once,
directly, so that the analyses see the calls. `join.ts` then puts the Python code in the place of these bodies, and that
code runs the function objects. The analysis saw direct calls only.

## Implementation Plan

- `src/ir/classes/idle-objects.ts`: a call in a body that `SourceJoin.replacesBody` names is no proof, because it stands
  for others. This uses the existing `functionAround` and the predicate that `sealed-callables.ts` already asks.
- `src/frontend/python/imported/join.ts`: `places` names all functions that get another body. `$exits`,
  `$raise` and `$fail` were missing, so the last two also kept a second body that nothing needs.

Acceptance: the test passes on both targets; no second list of what Python calls; programs without Python compile to the
same bytes, since nothing replaces a body there.

## Result

`issue-9872` passes again with a second case, two Python files that call the same TypeScript (55 of 55). `issue-9504`, `issue-9520`, `issue-9917` and `issue-10795` pass as before.
