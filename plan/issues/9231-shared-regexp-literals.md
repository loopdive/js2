---
id: 9231
title: "A RegExp literal that only calls test or exec makes no object"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: regexp
goal: standalone-mode
sprint: current
related: [9204, 8988, 7364]
---

# #9231: `/literal/.test(x)` without a new object

## Problem

Every evaluation of `/^foo/.test(x)` makes a RegExp object, its property table and its matcher, and drops them. After #9204
that is about a third of such a call. Nobody can see the object while `test` and `exec` are the realm's own.

## Implementation Plan

- `extern.regex` gets `shared`: every evaluation gives the same object, which only js2's own questions may see. It becomes a
  call of `js.object.shared-regexp` where the plain literal becomes one of `js.object.create-regexp`; both take the row of the
  same literal table (`regexp-literal-support.ts`).
- `src/backend/wasmgc/resources/native-regexp-shared-literals.ts` holds the objects, each made on first use.
- `lowerRegExpMethodCall` asks the shared object. The ordinary way makes the literal's own object: for the [[Get]] of the
  method, and else for the call behind the argument, so that a getter and the method it gives see the same one.
- Only literals without `g` and `y`: no search moves their `lastIndex`.

Acceptance: a replaced `test` or `exec` and a getter for them see a new object each time, as Node's do. Quality: no second
lowering beside #9204's, and the literal table and its checks serve both calls.

## Result

600 calls of `/^foo\(.*\)$/i.test(lines[i])` take 28 microseconds instead of 39 (least of 30 interleaved runs, Node 22,
2026-12-25). The other stages of
the program do not change, and its module grows by 0.2 %.

## Review

By an agent with fresh context, 2026-12-25.

- A wrong result, fixed before the change left the machine: `(a || b).slice(1)` lost its built-in method, as
  `methodNameOfCall` always looked behind the `if` of a receiver. It accepts both values now; the tests have such calls.
- 100 literals in 100 calls whose arguments may run code make the module 2.1 % larger: each call makes its object at two
  places. Left: the calls that see an object are the rare way, and both have to see the right one.
- Two names written twice, a guard that knew the old call only, and `(/a/).test(x)`, which was not covered: fixed.
