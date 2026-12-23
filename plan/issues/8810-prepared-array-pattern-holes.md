---
id: 8810
title: "Prepared: a hole in an array pattern skips the read of an array's element and adds one to an iterator's result"
status: backlog
created: 2026-12-23
updated: 2026-12-23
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

# #8810 — `var [a, , b] = o`

## Problem

A hole in an array pattern takes one step of the iterator and ignores its value (§8.6.2 IteratorDestructuringAssignment,
Elision). Two programs show another trace, on main 97dabd64b6 as well, 2026-12-23:

```js
var a = [1, 2, 3];
Object.defineProperty(a, 1, { get() { print("get"); return 5; } });
var [x, , y] = a; // node prints "get": the array iterator reads the element. Here nothing is printed.

var it = { [Symbol.iterator]() { return { next() { return { done: false, get value() { print("v"); return 1; } }; } }; } };
var [, b] = it; // node prints "v" once: the hole does not read the result's value. Here it is printed twice.
```

A proxy shows the first one too, since #8687: `var [a, , b] = proxy` lacks the `get` of key 1.

## Implementation Plan

To be written with the work. Both come from one place: the step for a hole should run the iterator and drop the result.
The walk over a pristine array may keep skipping an element that is a data property, since nobody can see that read.

## Acceptance criteria

- Both programs, and the proxy's, print what node prints.
- A pattern without a hole keeps its bytes.
