---
id: 9520
title: "Use TypeScript functions and classes from an imported Python file"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [9491, 9497, 9504]
---

# Use TypeScript functions and classes from an imported Python file

## Problem

TypeScript can import a Python file ([#9504](./9504-python-import.md)), but the Python file cannot use anything of the
program around it. The project lead wants both languages to work together in both directions.

## Implementation Plan

**What is there.** The generated TypeScript module for a Python file (the *facade*) already checks and converts values in
both directions, and Python code already calls one function of it, the one that throws. So a call of TypeScript needs no
new mechanism: Python calls a function of the facade, an *exit*, and that calls the TypeScript function.

**Structure.**

| File | What |
| --- | --- |
| `src/compiler/python-typescript*.ts` | the TypeScript file as Python's own syntax tree: definitions without a body, marked `foreign` |
| `src/frontend/python/imported/exits.ts` | the exits, counterpart of `entries.ts` |
| `imported/facade.ts`, `imported/join.ts` | text and callers of the exits, with the conversions that the entries use |
| the rest of the frontend | nothing new for calls: a foreign definition is a function or class of the module like any other |

An object of TypeScript is an instance of a class with one hidden field that holds the object; reading or setting a
field calls an exit. No instruction and no change in `src/ir/`.

**The analyses of the JavaScript** see placeholders where Python code will be. Each placeholder calls all exits with
values that nothing can guess, so no analysis takes a function or variable that Python uses for unused or constant.

**Acceptance.** Both backends; functions, classes, lists, defaults, None, errors, both files using each other; refusals
that name the place in the Python file; programs without `from` compile to the same bytes; an adversarial review.

## Result

Works on WasmGC and linear memory, in memory and from disk. Tests: `tests/issue-9520-python-uses-typescript.test.ts`.

**Cost**, measured 2026-12-25 on Node 22 with `optimize: 3`, median of nine: a million calls of a TypeScript function that
adds two numbers take 8.2 ms from Python on WasmGC and 5.0 ms on linear memory, against 0.5 ms from TypeScript. Passing
a list of 100,000 numbers and summing it takes 4.8 ms and 3.7 ms, most of it the copy.

**Review.** One with fresh context found that a file started late when Python used none of its names, that a docstring could
import a file, whole numbers refused where TypeScript wants a `number`, a private setter that Python could call, and
refusals at the wrong line. All are fixed, with tests. Not taken: one helper for the set-up of the two functions that call
over the border, because they share two lines.
