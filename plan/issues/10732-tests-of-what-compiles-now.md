---
id: 10732
title: "Three test files expect what the compiler no longer does"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: medium
horizon: s
complexity: S
feasibility: easy
task_type: test
area: tests
goal: ir-full-coverage
sprint: current
related: [9324, 9577, 7354, 7106]
assignee: "ttraenkler/claude-octane"
---

# Three test files expect what the compiler no longer does

## Problem

Three root test files fail on main. The merge queue does not run them. They failed in the same rows on 50bed423df (2026-12-31).

- `tests/issue-9324-guard-keys-spelled-method-names.test.ts`: under `guardKeys`, two modules find the built-in method instead of a
  TypeError. Since #9577 the compiler leaves out what nothing reaches, and nothing imports the second caller of the one and the export of the
  other. So the only call that is left spells the name, and the method is found rightly. Without that pass both answer TypeError. The
  guard stays wherever the function can get another key: where the entry exports it, calls it with a computed key or with one from
  outside, or reaches the call without the name.
- `tests/issue-7354-o1-define-property.test.ts`: five programs with their own `Object` were refused, and compile now.
- `tests/issue-7106-lever-o.test.ts`: seven known gaps (`it.fails`) answer as in Node now.

## Implementation Plan

1. The two modules of #9324 reach their other caller: one calls it, and the entry exports the function of the other.
2. The five programs of #7354 compare what they throw with Node.
3. The seven rows of #7106 leave the list of known gaps.

Acceptance: the three files pass, and no source file changes.
