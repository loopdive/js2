---
id: 8609
title: "Adding the result of an unannotated closure to a number aborts on the Prepared path"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: medium
feasibility: medium
reasoning_effort: medium
horizon: s
sprint: Current
task_type: bugfix
area: ir
language_feature: closures
goal: ir-full-coverage
related: [8049, 8532]
---

# #8609 -- Adding the result of an unannotated closure to a number aborts on the Prepared path

## Problem

```js
const sq = (x) => x * x;
function f(n) { let r = 0; for (let i = 0; i < n; i++) r += sq(i); return r; }
```

aborts `f` with "compound assign RHS has no numeric carrier (got dynamic)", measured on main fa8a250c62; so does
`var sq = function …`. The checker types `sq(i)` as a number, but a closure without annotations answers the dynamic
value. #8532 cures it for a function declaration, whose result contract the local asks (`resultCarries` in
`source-dynamic-provenance.ts`).

## Direction

`resultCarries` also answers for a call of a closure the source names: dynamic where its signature is
(`allDynamicClosure`), its annotation's type otherwise. Annotated nested functions are typed today and must stay so.
