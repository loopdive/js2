---
id: 9268
title: "IR: a function that stores an element plus a number into its parameter aborts at run time"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: typed-arrays
es_edition: multi
goal: performance
related: [8886, 8951, 9065, 9224]
assignee: "ttraenkler/claude-glorp"
origin: "Project lead, 2026-12-24: find out why js2 is slow on the programs of github.com/wasm-fyi/glorp, and improve it. Found by the review of #9224"
---

# #9268 — Numbers of an array, stored into a parameter

## Problem

```js
const I = new Int32Array(8);
function f(a) { a = I[a] + 1; return a; }
```

Every call of `f` is in sight and passes a number, so `a` is declared a number (#8886) and gets an `f64` slot. The body
was then refused, "assignment to "a" (f64) got dynamic", and `f` aborted when it was called.

A number that comes out of a memory of numbers is boxed for a user that may take any value (`vector-number-uses.ts`,
`goesToNumber`). A store counted as a user of numbers only if its target was a variable. For a parameter the number was
boxed, and the slot does not take a box.

## Implementation Plan

- `vector-number-uses.ts`, `storesNumber`: a parameter with a type of its own that is a number takes a number, which
  `vectors.isNumber` answers for its name already.
- An element itself (`a = I[a]`), which may be `undefined`, is not concerned: `number-parameters.ts` gives such a parameter
  no type unless the source declares one.

Acceptance: the programs of the test give the answer of the JS engine on both backends, and their arrays stay memory; no
second form of the parameter question.

## Result

`tests/issue-9268-stores-into-parameters.test.ts`: 16 programs on both backends.

Still refused, as before: a number that reaches the parameter through another target that takes any value
(`a = v = I[a] + 1` with an untyped `v`), and an element itself stored into a parameter declared `number`.
