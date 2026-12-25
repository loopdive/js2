---
id: 9232
title: "Prepared IR path: a local that starts as one of several texts and is changed later stops its function"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
language_feature: let, conditional expression, strings
goal: ir-full-coverage
sprint: current
related: [1058, 7354, 7687, 9223]
assignee: "ttraenkler/typescript-compile"
---
# #9232 — a local that starts as one of several texts and is changed later

## Problem

```js
let result = flag ? "in" : "out";
if (other) result += " (unmeasurable)";
```

On the Prepared path, this stops the function: `mutable binding 'result' (string) has no slot representation`. Found in
`formatVariance` of TypeScript 5.9.3 (main `41d010ca3`, 2026-12-25). `let result = "in"` works.

A local that starts as a text and is stored into again lives in the dynamic value (`slotlessInitializer`). The question
asked the flags of the initializer's type. `"in" | "out"` is a union, whose own flags say nothing about its members.

## Implementation Plan

`src/ir/dynamic/source-dynamic-locals.ts`: `slotlessInitializer` asks every member of a union. A union with a member
that has a slot (`"a" | 1`) is the dynamic value already, by the arm for values of several types.

Acceptance: the test gives Node's lines; no other program of the byte-identity corpus changes. Code
quality: one question in the place that asked it before, no second predicate.

## Result

As planned. The same programs also gave Node's lines on linear memory (run by hand, 2026-12-25).
