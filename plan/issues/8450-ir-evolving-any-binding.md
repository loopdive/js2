---
id: 8450
title: "Prepared IR path: a binding that starts at null takes an untyped value"
status: done
assignee: ttraenkler/claude-open-prs
created: 2026-12-22
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: easy
task_type: bugfix
area: ir
language_feature: lexical-bindings
goal: ir-full-coverage
sprint: current
related: [7354, 8486]
---

# #8450 — `let t = null; function f(x) { t = x; }`

## Problem (measured on main eb67fb97e8, 2026-12-22)

The function or the whole program was refused: "a dynamic value flows into any without a conversion". The rule
compared the target's type with the one object `getAnyType()` returns. TypeScript gives a binding without an
annotation that starts at `null`, `undefined` or nothing another object, its evolving `any`. The pattern is common: a
value kept from a callback, the resolving function of a promise, a setter's last argument. 83 test262 files named
this refusal first (corpus run of 2026-12-21).

A related wrong answer: a read narrowed to the last store the checker sees misses a store in a called function.
`let t = null; function set() { t = "7"; } function r() { t = 1; set(); return t; } print(r() + 1)` printed 8, not 71.

## Implementation Plan

1. PR 8538 carried a fix of its own (`isCheckerAny`, `narrowedReadHolds`). A review of its merge with main found four
   programs it refuses and main runs.
2. Measure on current main what that PR would still add.
3. Nothing: land its test file without the compiler change, plus the programs of that review.

Quality criterion: no second rule for a question main's provenance already answers.

## Result (main abbc5638d1, 2026-12-24)

- All 11 rows of PR 8538's test file pass on main without its change.
- 24 further programs agree with node, among them the review's four and the one PR 8538 refused itself
  (`t = u; u = t`). These five are rows of `tests/issue-8450.test.ts` too.
- The review of 2026-12-23 ran 82 test262 files with such bindings: 47 pass on main and 47 with PR 8538.

Not checked again: about 5 of that review's 103 programs which main refused then and PR 8538 ran. They were not kept.
