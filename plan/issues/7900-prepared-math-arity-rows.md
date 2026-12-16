---
id: 7900
title: "Main red: #7666's Prepared wrong-arity Math refusal rows are stale after #7883"
status: done
created: 2026-12-07
updated: 2026-12-07
completed: 2026-12-07
priority: high
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: testing, ir
goal: ir-full-coverage
sprint: current
horizon: s
es_edition: ES5
assignee: ttraenkler/T-main-red
related: [7883, 7666, 7895]
---

# #7900 — two stale refusal rows in `tests/issue-7666-math-prepared.test.ts`

## Problem

On main 20043518 (2026-12-07) `tests/issue-7666-math-prepared.test.ts` fails 2 of 23: "Math.exp without an
argument" and "Math.exp with an extra argument" expect the Prepared path to refuse `Math.exp()` and
`Math.exp(1, 2)`. #7883 (merged as PR #7925) adapts a Math call with a missing or extra argument per §21.3 instead
of refusing it, so both programs now compile. The file was not among that PR's changed root tests, so its
pre-commit and pre-push runs did not cover it.

## Implementation Plan

Test-only. In `tests/issue-7666-math-prepared.test.ts`, the two refusal rows become one node-agreement row in the
file's existing `PROGRAMS` list: `Math.exp()`, `Math.log()` and `Math.pow(2)` (a missing argument reads
`undefined`), and `Math.exp(1, n++)`, `Math.pow(2, 3, n++)` followed by `n` (an extra argument is evaluated and
dropped), and `Math.exp(o, extra())`, where the extra argument's side effect must come before the first
argument's `valueOf` (node: `fv`). Only members exact on main are used. The header comment states the adaptation.

Other tests pinning a wrong-arity Math refusal: none (grep over the test files that assert a refusal).

Also: `plan/issues/7883-math-wrong-arity-native-lowering.md` was still `in-progress` after #7925 merged; set to done here.

## Result (2026-12-07)

Base main 20043518. `tests/issue-7666-math-prepared.test.ts`: 2 failed / 21 passed on main; 22/22 with the change,
on node 22.23.5 and 25.9.0 (node 24 is not installed in this container).
