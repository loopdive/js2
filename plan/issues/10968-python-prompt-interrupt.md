---
id: 10968
title: "Python prompt: a program can catch Ctrl-C again"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bug
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [10090, 10110, 10146]
---

# Python prompt: a program can catch Ctrl-C again

## Problem

`except KeyboardInterrupt` at the prompt does not catch Ctrl-C since b0b763e348 (pull request 10632), and the page with the Python tab has the same fault. `tests/issue-10110-python-hot-code.test.ts` and `tests/issue-10146-python-prompt-page.test.ts` fail on main. No pull request noticed, because the checks run only root tests that a pull request changes.

The prompt made a second class `KeyboardInterrupt` beside the built-in one. Until that commit it replaced the built-in class for everybody. Since then a program sees the changed names, and the evaluator keeps the original classes for what it raises itself. So the program named one class and the prompt raised the other.

## Implementation Plan

- `src/frontend/python/interactive/session.ts`: remove the second class. The built-in one (`staged/standard/exceptions.ts`) exists in every program.
- The prompt raises it without an argument, so that `repr` gives `KeyboardInterrupt()` as in CPython and not `KeyboardInterrupt('')`.
- `SystemExit`, `exit` and `quit` stay: only the prompt has them.
- Quality: one definition instead of two, no new code.

## Acceptance criteria

- A command catches Ctrl-C, interpreted and compiled.
- `builtins.KeyboardInterrupt is KeyboardInterrupt`.

## Result

Both failing tests pass, and `tests/issue-10090-python-prompt.test.ts` has a case for the two criteria. Compiled programs do not use the changed file.
