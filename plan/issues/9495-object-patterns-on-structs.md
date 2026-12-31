---
id: 9495
title: "An object pattern reads a struct's slots"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: destructuring
es_edition: ES2015
goal: performance
related: [8948, 9045, 9425]
assignee: "ttraenkler/claude-memory-release"
loc-budget-allow:
  # 2026-12-25: a body for direct calls binds the patterns of its parameters where it binds the others.
  - src/ir/from-ast.ts
origin: "Thread 'Free memory statically, collect only leftovers', step 3: objects that a function takes apart at once, 2026-12-25."
---

# #9495 — An object pattern reads a struct's slots

## Problem

`function area({ w, h }) { return w * h; }` with `area({ w: i, h: 3 })` makes an ordinary object and looks both properties
up by name. With `o.w * o.h` instead of the pattern the object is a struct (#9433). `general-uses.ts` takes every pattern
for a use that a struct cannot answer.

## Implementation Plan

- `src/ir/classes/pattern-parts.ts` (new): the key that a part of a pattern spells, and the value that the pattern takes
  apart: that of a declaration's initializer, of a parameter over all calls, or of a part of the pattern around it.
- `general-uses.ts` asks it. A rest, a computed key and an array pattern stay general uses, and so do the heads of loops,
  `catch` and assignments.
- `sealed-places.ts`, `sealed-facts.ts`: a part is an access like `value.key`, with the same facts.
- `dynamic-binding-pattern.ts` reads a part with that access where there is one, at its place in the order.
- `sealed-callables.ts`: a parameter that is a pattern without defaults does not keep a function from having a body for
  direct calls, which takes the struct as it is.

Acceptance: every answer as in JavaScript, also where a name gets a value of another type later; the first program below
takes as long as with `o.w * o.h`. Quality: no second lowering of patterns and no second kind of access.

## Result

Measured 2026-12-25 on a shared 4-core cloud box, Node 22, `wasm-opt -O3`, 3,000,000 passes, best of 5, against
`claude/ir-splay-speed` at 324cefe5eb. V8 takes 4.6 ns for each.

| ns for each pass | WasmGC before | after | linear before | after |
|---|---:|---:|---:|---:|
| `area({ w, h })` | 52.9 | 14.7 | 85.5 | 14.9 |
| `const { w, h } = make(i)` | 52.9 | 14.6 | 89.7 | 15.1 |
| `const { x } = new K(i)` | 95.5 | 14.5 | 122.7 | 14.9 |
| `f({ a: { b }, c })` | 84.1 | 14.6 | 144.5 | 21.7 |

The programs get smaller: 12,136 to 11,079 bytes for the first on WasmGC, 36,193 to 12,139 for the third.

`tests/helpers/sealed-claims.ts` compares the facts for the parts of a pattern in a declaration, a function or a class
with a run in Node, except for what a default gives.

Simplified: an access and a part ask one function which key they spell, and the analysis and the facts have one rule for a
default.

### Limits

- Only programs with a constructor of their own, in one file, have structs so far (#9433).
- A default in a parameter's pattern keeps the function from having a body of its own. The slots are read all the same.
- `proven-arrays.ts` still gives up all arrays of a program that has a pattern in a parameter.
