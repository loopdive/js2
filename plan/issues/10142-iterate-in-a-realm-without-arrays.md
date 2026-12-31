---
id: 10142
title: "A program that iterates a typed array and makes no array does not compile"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: critical
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: runtime
language_feature: for-of, typed arrays
goal: correctness
related: [10062]
---

# #10142 — Iterating where the realm has no arrays

## Problem

Since issue 10062 this stops with "native realm array iteration: missing arrays or entries", on both backends (main
c6ae3daf18, 2026-12-27):

```js
export function main() { const X = new Int32Array(4); X[1] = 5; let s = 0; for (const v of X) s += v; return s; }
```

The start of an iteration asks whether the value is an array that is walked by its indices. A program that makes no
array has none in its realm, and the test threw instead of answering. `tests/issue-8886-number-buffers.test.ts` fails on
main because of it; no check of the merge queue runs that file.

## Implementation Plan

`src/backend/wasmgc/resources/native-realm-array-iteration.ts`: without the arrays of the realm the answer is 0, "says
nothing", and the iteration starts the general way. An array of the realm is an instance of a type that only the arrays'
part of the realm makes, so no value can be one. Nothing to simplify: one condition becomes two.

Correct when programs that iterate typed arrays, texts and `arguments` without an array compile and agree with Node on
both backends, and issue 8886's tests pass. Clean when the answer is given where the arrays are looked up.

## Result

Six new rows in `tests/issue-10062-quick-array-iteration.test.ts`, all of which fail without the change. All 46 pass, and
all 132 of issue 8886.

A reviewer with fresh context compiled 76 more programs on both backends; all agree with Node. No other operation has the
same fault: the others that need arrays are listed in `ARRAY_CONTRACTS`, which brings the arrays along.
