---
id: 8705
title: "Prepared: a member of an object that a conditional chose does not reach a typed place"
status: backlog
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: s
feasibility: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
related: [8434, 8378, 8633, 8668]
---

# #8705 — `const o = c ? { v: 1 } : { v: 2.5 }; const n: number = o.v;` aborts

## Problem

A conditional over two object literals joins on the dynamic value (#8434), so a member read of it is dynamic as well. Where such a value goes to a
place typed `number` or `string`, the function aborts at run time. Measured on main `4d55a254a3`, 2026-12-23; the same before #8434:

| Program, with `const o = c ? { v: 1 } : { v: 2.5 }` | Abort |
| --- | --- |
| `const n: number = o.v` | local 'n' annotated as f64 but initializer is dynamic |
| `g(o.v)` with `function g(x: number)` | a dynamic value flows into number without a conversion |
| `return o.v` with the result `: number` | the same; right in an exported function |
| the same three with strings | the same reasons; the result needs `dyn.string_carrier`, which has no Prepared intrinsic |

`function f(o: any) { const n: number = o.v; … }` has the same end, so the conditional is one source of such a value, not the cause.
`let t = 0; t += i % 2 ? i : null;` in a function aborts too (compound assign RHS has no numeric carrier); at script level it agrees with node.

## Implementation Plan

1. #8668 answers this for a member of a literal the local holds itself: a read planned to answer a number stays a number, in the provenance. Extend
   that plan to an object that a conditional or a logical operator chose, where every arm is a literal that holds the property as a number.
2. #8378 lets a Number slot take what a function value answers. What of the rest it covers is to be measured once it is on main.

**Code quality.** One plan for a member read, asked in the provenance; no second rule for a joined object.

## Acceptance criteria

- The rows above agree with node, or the value keeps its named abort where an arm holds another type.
