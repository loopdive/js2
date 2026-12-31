---
id: 9788
title: "IR: a JavaScript function without a result is exported as a global, so no program with a timer is valid"
status: done
assignee: ttraenkler/es5-rest
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
language_feature: functions, timers
goal: ir-full-coverage
sprint: current
related: [9554, 9257, 9263, 9780]
---

# #9788 — exported functions without a result

## Problem

`export function f() {}` in a JavaScript file became an exported global in place of a function (main f4a1cc3f1c,
2026-12-26). The start of a program with timers calls the export `__js2b_run_jobs`, so `setTimeout(() => {}, 1)` compiled
to an invalid module: "not enough arguments on the stack for call" in `__start_clock`. Bisected to #9554: the flow answers
`undefined` for the result of such a function, where TypeScript's inference answered `void`, and only `void` makes a
signature without a result.

## Implementation Plan

`resultOf` in `src/checker/flow-checker.ts`: a result that the flow finds to be `undefined` alone has the type `void`, as
TypeScript infers it. The readers of a signature stay as they are.

The test of the console library (#9263) no longer looks at the text form, which #9780 writes on request only.

**Acceptance criteria.** The export is a function and a timer runs; `tests/issue-9263-compiled-console.test.ts` passes.
Code quality: one place, no second rule in the readers.

## Result

Both hold. The other failures that file had on main 0233303a0 were #9769's.
