---
id: 9838
title: "IR: a `var` or a function named as a parameter of a pattern, and an iterated arguments object, no longer trap"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: medium
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ir
language_feature: function-parameters
es_edition: ES2015
goal: ir-full-coverage
related: [8952, 7926, 7928, 7961, 9427]
assignee: "ttraenkler/number-loops"
origin: "Three programs that end with \"unreachable\" on main, reported by the thread that watches the merge queue."
---

# #9838 — names of parameters declared again in the body, and an iterated arguments object

## Problem

These programs compile and then end with "unreachable", on both backends (main `1085356046`):

```js
function f({ x, y }) { var y = y + 1; return x + y; }                       // redeclaration of 'y'
function g({ x, y }) { function y() { return 7; } return x + y(); }         // function declaration overlaps …
function h() { var [a, b] = arguments; arguments[0] = 5; return a + b; }    // no message
```

- The first two are refused for every list that is not simple (a pattern, a default, a rest parameter). Without an
  expression in the list, §10.2.11 gives the body the parameter's binding. With one, the body has bindings of its own
  (steps 27 and 28), which start with the parameter's value. Only code of the list that runs later can tell: a closure
  made there, or an `eval`.
- `var { x } = …` with the name of a parameter is refused also for a simple list.
- An arguments object is iterated by `Array.prototype.values`. A program without an array does not hold that method, and
  takes the object's for another one.

## Implementation Plan

| Change | Where |
| --- | --- |
| One question decides whether body and list share a binding: does a closure or an `eval` of the list name it? | `namesInListClosures` in `src/ir/functions/function-hoisting.ts`, asked for a `var`, for a function and (instead of a copy of the same walk) by `listClosureSharesWrittenParameter` |
| A leaf of a `var` pattern asks what a `var` declarator asks | `writesExistingBinding`, used by `localLeafBinder` in `from-ast.ts` |
| A parameter such a leaf writes is no proven number, as one an assignment pattern writes | `onlyStores` in `number-parameters.ts` |
| A program that iterates and has an arguments object holds the arrays' methods | `source-plain-objects.ts` |

- A binding apart from the parameter's stays refused: it needs a second cell, and no real program was found that has one.

### Acceptance criteria

- The three programs, and the same with defaults, rest parameters, methods, generators and loops, answer what Node does.
- A name that a closure of the list reads is still refused, never shared.
- Programs without such names keep their bytes.
- Code quality: one rule for `var`s and functions, one walk over the list.

## Result

- `tests/issue-9838-parameter-names-in-the-body.test.ts`: 60 tests on both backends pass. The 26 programs that run were tried on main: 25
  of them fail there.
- 400 random programs of four functions each, with every kind of list, `var`s, patterns, loops, closures and functions of
  the parameters' names: 368 give what Node gives, 32 are refused (a closure in the list, or a read before its
  parameter is bound), none is wrong.
- The 805 programs of `scripts/prepared-byte-identity.mts` have the same bytes as on main `1085356046`.
- 7926, 7928, 7961, 8490, 8952 and 9742: 103 tests pass. One of 7961 asked for the refusal of a program that runs now,
  and has a closure in its list instead.
