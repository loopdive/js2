---
id: 7748
title: "issue-7354-f0: MODULE_ONLY fixture stopped refusing after #7763 (trailing var lowers)"
status: done
created: 2026-12-03
updated: 2026-12-03
completed: 2026-12-03
priority: high
feasibility: easy
reasoning_effort: medium
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7354
related: [7603, 7705, 7707]
---

# Main-red: two #7354 F0 goal rows

## Problem

On origin/main edf1ee04 (and 04b84aa9), `tests/issue-7354-f0-dead-top-level-bindings.test.ts` fails two rows of
"goal-dependent early errors inside a dead binding" (`scriptGoal=undefined`, `inferModuleStrictArguments=false` and
`undefined`): `MODULE_ONLY` (`var g = function () { var await; };`) compiles, the row expects a refusal.

A first-parent bisect over a30db1c6..edf1ee04 names 04b84aa9, PR #7763 (#7603, Prepared functions complete after
a trailing `var`): `isPreparedFallthroughTail` (`src/ir/function-returns.ts`) admits a trailing var statement, so the
body `var await;` now lowers.

The file measures the elision by where a kept binding refuses (its header: "these programs keep or drop a binding
whose function body refuses"). `MODULE_ONLY` refused only because a trailing `var` did not lower. When the goal is
unstated the compile reads the source as a Script, in which `var await` is legal, so compiling the kept binding is
correct. The elision still keeps it. The fixture went stale; this is not a regression.

## Implementation Plan

Test-only. `MODULE_ONLY` also reads `new.target`, the refusal the file's `DEAD` and `LEGAL` fixtures use: kept →
refuses, dropped → compiles, under every option set. No source change, so bytes are identical.

Acceptance: the f0 file passes on main; the row still tells a kept binding from a dropped one.

## Result

`tests/issue-7354-f0-dead-top-level-bindings.test.ts`: 89/89 on edf1ee04 + this change.
