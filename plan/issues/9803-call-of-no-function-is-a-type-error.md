---
id: 9803
title: "In a program without function values, a call of something that is no function is no TypeError"
status: done
created: 2026-12-26
completed: 2026-12-26
priority: high
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
language_feature: calls
goal: correctness
related: [4656, 9577]
---

# #9803: the TypeError of a call without a function

## Problem

```ts
const o: any = { k: 1 };
try { o.k(); } catch (e) { e instanceof TypeError; } // false, Node: true
```

A program that creates no function value has no dispatcher for calls through a value. #9577 made such a call the run-time
abort where it runs, for it had refused the whole function before. But what the callee holds there is hardly ever a function.

## Implementation Plan

`dynamic-value-legalization.ts`: such a call goes through `requireCallable`, as every other place that needs a callable
value does: the TypeError for a value that is no function. The abort stays for a built-in function, which alone can be one
there.

Acceptance: the program above and its siblings answer what Node answers, on both backends; code that never runs still costs
no refusal (test of #9577).

## Result

`tests/issue-9803-call-of-no-function.test.ts`: a missing method, a method that holds a number, a value called by its name,
the arguments evaluated before the error, on both backends. The two tests of #4656 pass again. Two tests that
expected the abort (issue-7354-f2, issue-7354-m-refusals) now expect Node's answer.
