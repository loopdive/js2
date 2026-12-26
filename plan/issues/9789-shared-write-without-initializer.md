---
id: 9789
title: "Prepared path: a program of functions alone fails on a write to a property (__ir_named_write_throw has no declaration)"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: critical
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
related: [9768, 8863]
---

# #9789 — A write calls a shared function the program has no owner for

## Problem

Since #9768 a write to a constant key calls a shared function off a receiver that is no ordinary object. A shared function
belongs to a startup initializer, and a program of functions alone has none, so
`export function run(n) { Object.prototype.foo = n; }` failed with "runtime callable runtime|22:__ir_named_write_throw has no canonical
declaration". `tests/issue-8530-local-records.test.ts` shows it. The full list of root tests runs after the merge only.

## Implementation Plan

`dynamic-member-writes.ts` asks what the access by a computed key asks already. The builders' flag for it,
`sharesComputedAccess`, is now `sharesAccesses`, one flag for both. Such a program writes every receiver in place, as before
#9768.

Acceptance: both tests pass; no byte differs in a program with an initializer; no second flag for the same question.
