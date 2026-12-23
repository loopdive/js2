---
id: 8749
title: "Prepared path: a constructor only passed along or compared must not bring its construction"
status: ready
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: m
feasibility: hard
task_type: performance
area: ir
language_feature: builtin-constructors
goal: ir-full-coverage
sprint: current
parent: 7557
related: [8663, 8694]
---

# A constructor that is only passed along or compared

## Problem

Since #8663 a constructor the source reads as a value is held with its call and its `new`. A program that only compares it
or reads a property of it pays for a construction it never runs. Measured by the reviewer of #8663 on 2026-12-23, binary
size in bytes, cc38cc9d19 against cbb7d6c8ae:

| Program | Without #8663 | With it |
|---|---|---|
| `function n(C) { return C.name; } n(RegExp)` | 33,942 | 95,447 |
| `t(TypeError, f)`, whose `t` only compares `e.constructor === C` | 27,158 | 46,331 |
| `n(Map) + n(Set)` | 47,713 | 57,600 |

On random samples the growth is +0.21 % (69 programs of the corpus) and +1.49 % (63 of the 611 files of #8663).

## Implementation Plan

Not designed yet. The use is decided in `constructorUse` (`src/ir/objects/source-plain-objects.ts`), where an argument of a
source function is a value and nothing says what the callee does with it. Measure first how many corpus programs only
compare or read.

- A constructor needs its construction only if some value of the program may be called or constructed that can be it.
- Ask an existing answer (the call's targets, the parameter's uses), no new walk of the source beside `programObjects`.
- `assert.throws(TypeError, …)` of the test262 harness is the common case: its helper compares and reads `name`.

Acceptance

- The three programs above are within 2 % of their size without #8663, and equal Node.
- Every program of `tests/issue-8663-constructor-through-a-value.test.ts` still equals Node.
- A constructor wrongly judged as not constructed must stop by name, never answer wrongly.
- Quality: one question for the use of a constructor; no second list of names.
