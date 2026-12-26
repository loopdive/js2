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
  (steps 27 and 28), which start with the parameter's value. Only a closure made in the list can tell.
- `var { x } = …` with the name of a parameter is refused also for a simple list.
- An arguments object is iterated by `Array.prototype.values`. A program without an array does not hold that method, and
  takes the object's for another one.

## Implementation Plan

| Change | Where |
| --- | --- |
| A `var` with the name of any parameter writes the parameter's binding, not only one of a simple list | `sharesParameter` in `src/ir/functions/function-hoisting.ts` |
| A function with such a name is not refused: the entry gives it a cell of its own, and a closure of the list keeps the parameter's value | `declaresOverNonSimpleParameters` and its two callers go away |
| A leaf of a `var` pattern asks what a `var` declarator asks | `writesExistingBinding`, used by `localLeafBinder` in `from-ast.ts` |
| A parameter such a leaf writes is no proven number, as one an assignment pattern writes | `onlyStores` in `number-parameters.ts` |
| A program that iterates and has an arguments object holds the arrays' methods | `source-plain-objects.ts` |

- A `var` that writes a name which a closure of the list reads needs a binding of its own. #9786 brought that to main for
  functions that take dynamic values, together with the first two rows of the table. A function that takes its
  parameters as numbers still refuses it.

### Acceptance criteria

- The three programs, and the same with defaults, rest parameters, methods, generators and loops, answer what Node does.
- A `var` is never shared with a closure of the list that can tell.
- Programs without such names keep their bytes.
- Code quality: one rule for simple and other lists, and less code than before.

## Result

- `tests/issue-9838-parameter-names-in-the-body.test.ts`: 64 tests on both backends pass. Of its 29 programs that run,
  27 failed on main `1085356046`. #9786 has repaired 18 of them since, and 9 still fail on main `611d14cef1`.
- 200 random programs of four functions each, with every kind of list, `var`s, patterns, loops, closures and functions of
  the parameters' names: 172 give what Node gives, 28 are refused (almost all for a read before the parameter is bound),
  none is wrong.
- The 805 programs of `scripts/prepared-byte-identity.mts` have the same bytes as on main `611d14cef1`.
- 7926, 7928, 7961, 8151, 8269, 8490, 8952 and 9742 pass. 7961 had a test for a refusal that is gone.
- What it costs: a program without an array, which iterates something and passes `arguments` on, holds the arrays'
  methods now: 73,989 bytes instead of 70,595 in the reviewer's example.

## Review

A fresh reader found no program that worked on main and is now refused or wrong. The first version asked whether a
closure or an `eval` of the list names the parameter. The reader showed that this only refused programs that run: the
question is gone, and with it a function, a walk over the list and an error message.

## Not done

A parameter that is there twice, `function f(x, x) { x = x + 1; return x; }` in sloppy code, reads the first one where it
is written. That is wrong on main too, and now also with `var { x } = …`, which was refused.
