---
id: 8729
title: 'Prepared: `var parseInt; parseInt("7"); parseInt = f;` reads undefined before the assignment'
status: ready
sprint: current
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
goal: ir-full-coverage
depends_on: [7672]
related: [7672, 7354]
---

# #8729 — a global's `var` that is assigned later starts at `undefined`

## Problem

`var X;` of a name the global object already has keeps the existing value (CreateGlobalVarBinding, §9.1.1.4.17).
#7672 takes such a declarator out of the program, but only where nothing assigns the name. An assigned name keeps a
variable of its own, which starts at `undefined`:

```js
var parseInt;
var a = parseInt("7"); // node: 7; Prepared: a call of undefined
parseInt = function () { return 5; };
```

Names the realm serves as constructors or namespaces (`Math`, `Map`) are refused by name in that program
(`scriptVarOfRealmGlobal`); the global functions are not.

## Implementation Plan

To be measured first: what a program that assigns the name without the `var` does today (on main 39e4cc268c,
2026-12-23, `parseInt = f` without a declaration is refused as an assignment to an undeclared identifier). Two ways:

- the variable's slot starts with the realm's built-in; the slot has no start expression today;
- an assignment writes the global object's property, and every read of the name asks that object.

## Acceptance

- The program above answers as node, also with the read inside a function called before and after the assignment.
- `var parseInt; parseInt = f;` keeps its result, `var Math; Math = v;` answers as node or stays refused by name.
- Programs without such a declaration are byte-identical to main.
