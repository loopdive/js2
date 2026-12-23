---
id: 8554
title: "Prepared IR path: nine tests of call, apply and bind pin aborts that main has replaced with the right answer"
status: done
assignee: ttraenkler/session-e
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: test
area: ir
language_feature: functions
goal: ir-full-coverage
sprint: current
related: [7557, 7560, 8455, 8414]
---

# #8554 — nine tests pin aborts that are right answers now

## Problem

On main 6609241946, with no change of ours, nine cases of `tests/issue-7557-function-call.test.ts`,
`tests/issue-7560-apply.test.ts` and `tests/issue-7560-bind.test.ts` fail. Each expects a run-time abort or a refusal, and
each program now answers as node does (found with #8455 and PR 8477, 2026-12-22). A pull request that touches one of the
files, or is selected with it, fails in the merge queue for a reason that is not its own.

| File | Case | Pinned | Now, as node |
|---|---|---|---|
| 7557 | `Array.prototype.reverse.call(a)` | abort | reverses the array and returns it |
| 7557 | `Function.prototype(1)` | refusal | `undefined` |
| 7560-apply | a sloppy callee given `null` as this | abort | the global object |
| 7560-apply | `Array.prototype.reverse.apply(a, …)` | abort | reverses the array and returns it |
| 7560-bind | `new` of a bound function | abort | an instance of the target |
| 7560-bind | `reverse` bound through `call` | abort | reverses the array and returns it |
| 7560-bind | a sloppy target bound to `undefined` | abort | the global object |
| 7560-bind | `(function () {}).bind()` | refusal | a function that answers `undefined` |
| 7560-bind | `Function.bind(null)` | refusal | a function |

## Implementation Plan

Tests only. Each case moves to the group of its file that compares with node, where a wrong answer must throw; none is
deleted without such a comparison. One limit behind the last case stays: a call of the bound `Function` aborts, where node
returns a function. That becomes a case of the abort group.

**Quality criterion:** no new helper and no new group. **Correctness criterion:** the three files pass on main.

## Result

All 83 tests of the three files pass on main fa8a250c62 with this change (2026-12-22, one run on a loaded machine, 652 s). On main 6609241946 without it nine of them fail.
