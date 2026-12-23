---
id: 8801
title: "Land the queued pull requests that conflict with each other in one merge-queue entry"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: process
area: ci
goal: dev-velocity
related: [8346, 8312, 8541, 8589]
---

# #8801: land the queued pull requests that conflict with each other in one merge-queue entry

## Problem

On 2026-12-23 at 09:31Z the merge queue held 43 pull requests (`GET /pulls`, state open). 19 of them conflicted with
another one ahead of them, so each would have dropped out when its turn came, gone back to its lane for a merge, and
queued again at the tail. The queue lands about 13 pull requests an hour.

## Implementation Plan

- Merge the heads of the queued pull requests, unchanged, into one branch, and resolve each conflict in its merge commit.
  GitHub marks a pull request as merged once its head is on main, so the lanes keep their pull requests and history.
- Leave out a pull request whose conflict is a design choice between two lanes.
- Acceptance: typecheck, lint, the ratchets and every root test file the branch changes pass, with the
  Prepared-agreement pins.

## Result

What the merges themselves changed, beyond a plain union of both sides:

- **`instanceof` beside a Proxy** (from #8541 with #8589). The shared property read reads any key, so the realm of a
  program with proxies holds `Function.prototype[Symbol.hasInstance]` without being able to call it, and `instanceof`
  aborted. Such a program now takes the ordinary algorithm (`ordinaryHasInstanceTest`,
  `src/ir/program/dynamic-function-operations.ts`). Test: `tests/issue-8589-ir-has-instance-unscopables.test.ts`.
- **A call target inside `with`** (#8346). `with (o) { f() = 1; }` called the outer `f` instead of `o.f`. A discarded
  call now resolves through the object environments first (`lowerDiscardedExpression`, `src/ir/from-ast.ts`). Test:
  `tests/issue-8312-call-assignment-targets.test.ts`.
- **Duplicates folded.** #8346 and #8312 had built the same rule twice; #8346's module stays, #8312's tests came along.
  The two tables of `Math` methods are one (`src/shared/contracts/math-methods.ts`). `getOfObject` and the unused
  `requireOwnSpecies` are gone, and `Array.from`'s own element store uses `createDataElement`.
