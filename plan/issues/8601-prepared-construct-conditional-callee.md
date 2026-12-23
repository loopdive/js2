---
id: 8601
title: "Prepared: `new (c ? function () {} : function () {})()` throws out of compile()"
status: backlog
created: 2026-12-22
updated: 2026-12-22
priority: low
horizon: s
feasibility: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
related: [8434]
---

# #8601 — A construct whose callee is a conditional of two function expressions

## Problem

```js
function k(c) {
  return new (c
    ? function () {
        this.z = 1;
      }
    : function () {
        this.z = 2;
      })().z;
}
```

`compile()` throws "native invocation requirements: invocation callee is not its selected source allocation" (main `059edb3e54`, 2026-12-22, and the
same before #8434). With the two functions in variables (`new (c ? A : B)()`) the program runs and agrees with node.

## Implementation Plan

1. The selection of the source allocation takes one arm's function for the callee. Where the callee is a conditional, select none, so that the construct
   goes the way of any function value.

## Acceptance criteria

- The program above agrees with node, in a function and at the top level; nothing throws out of `compile()`.
