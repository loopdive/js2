---
id: 9721
title: "Python: lambda"
status: done
created: 2026-12-26
updated: 2026-12-31
completed: 2026-12-31
priority: medium
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [9491, 9634, 9720]
---

# Python: lambda

## Problem

`sorted(items, key=lambda p: p[1])` is in most Python programs, and the frontend refused every `lambda`.

## Implementation Plan

- **A lambda is a struct with the local variables it uses** (`lambdas.ts`). Its type (`lambda-type.ts`) names the code, so every call is direct: no table, no reference to a function, no new IR.
- **Its code is a function without types** (`generic.ts`), with the held variables in front of its own parameters. One lambda can take an `int` here and a `str` there.
- **Python looks at a variable when the function runs, a struct holds its value from before.** So a lambda is refused if it uses a local variable that gets several values or loses its value, unless nothing runs it after the expression around it: `key=` of `sorted`, `min`, `max`, `sort`, `heapq` and `bisect`, a `map` or `filter` directly in `list`, `sum`, `sorted`, `min` or `max`, also in `any` and `all`, and a lambda that is called where it stands. A lambda inside of another one gets the changing variables as such: a parameter of the outer lambda's code says that it `changes`.
- What the code cannot do with its values is reported at its place in the lambda.

Acceptance: random programs with lambdas in every place that takes a function give the same as CPython 3.13 on both backends, or are refused with the line.

## Result

- 48 random programs (`sorted`, `min`, `max`, `map`, `filter`, `groupby`, `accumulate`, `takewhile`, `nsmallest`, `nlargest`, `bisect_left`, nested lambdas): all the same as CPython 3.13 on both backends.
- The review found that `(lambda: lambda: i)()` kept an old `i`; it is refused now.

## Simplified

- Calls of anything that is no name (`f(1)(2)`, `[f][0](1)`) go one way.

## Not in this issue

- Two lambdas in one variable or list, defaults, `*args`, a lambda in a field or as an argument of a function with types (`Callable`), and one that calls itself.
- A lambda also works in a program without types, where its values are CPython's objects if they have to be. The refusals of the typed translation are remembered by place in the tree, so
  the code of a lambda and a call with `*pair` are the same nodes in each translation.
