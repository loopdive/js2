---
id: 8810
title: "Prepared: a hole in an array pattern reads the value of the iterator's skipped result"
status: backlog
created: 2026-12-23
updated: 2026-12-24
priority: low
horizon: s
sprint: backlog
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
parent: 7354
related: [8687, 8690]
---

# #8810 — `var [, b] = iterator`

## Problem

A hole in an array pattern takes one step of the iterator and ignores its value (§8.6.2 IteratorDestructuringAssignment,
Elision). On main 6be659ccc9, 2026-12-24, it reads that value:

```js
var it = { [Symbol.iterator]() { return { next() { return { done: false, get value() { print("v"); return 1; } }; } }; } };
var [, b] = it; // node prints "v" once: the hole does not read the result's value. Here it is printed twice.
```

The other half of this issue as first filed, a hole over an array (or a proxy of one) that did not read the element, no
longer reproduces.

## Implementation Plan

To be written with the work: the step for a hole should run the iterator and drop the result.

## Acceptance criteria

- The program prints what node prints.
- A pattern without a hole keeps its bytes.
