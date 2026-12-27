---
id: 10028
title: "Typed arrays in fields and in parameters of methods keep their fast memory"
status: in-progress
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: m
complexity: L
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
language_feature: typed arrays, classes
es_edition: multi
goal: ir-full-coverage
depends_on: [9091, 9115, 10010]
related: [9566, 9978]
origin: "Project lead, 2026-12-26: loops over objects should divide between threads too"
---

# #10028 — Typed arrays in objects

## Problem

A typed array that only variables and plain functions hold is a vector of its numbers (#9091). One that a field holds, or
that a method gets, is an object of the realm: each access goes through a function that looks at its kind, its buffer and
its bounds. So `this.data[i]` is 5 to 40 times slower than in V8, and no such loop can be divided between threads (#10010).

Median time in ms, Node 25.9, `optimize: 3`, 2026-12-27, 25b5b2aed8 (`.tmp/ta/speed.mts`):

| Program | V8 | linear | standalone |
|---|---|---|---|
| matrix class, `get` and `set` | 2.08 | 65.08 | 59.09 |
| blur of a grid in a method | 1.70 | 26.99 | 28.66 |
| particles, one array per value | 1.13 | 30.96 | 30.95 |
| buffers handed to a method | 1.75 | 69.98 | 110.01 |
| bytes with a cursor | 0.77 | 4.36 | 3.68 |
| the blur as a plain function, for comparison | 1.38 | 0.83 | 1.29 |

## Implementation Plan

The object flow (`analysis/object-flow/`) already knows which arrays reach a field or a parameter. It proves ordinary
arrays there (#9115). Typed arrays become a third form of those, and the code for their elements is the one of #9091.

| Step | Where |
|---|---|
| A typed array is proven if it is only read, stored into, filled, copied and handed on | `proven-arrays.ts`, new `typed-array-uses.ts` beside it |
| It is a struct with one slot, the vector of #9091, so references, null, tests and results need nothing new | `sealed-shapes.ts` |
| What memory an expression holds is asked of the object flow too | `source-number-buffers.ts` |
| Its elements, `length`, `fill` and `set` | existing: `number-buffer-lowering.ts`, `number-buffer-writes.ts` |

- **One array has one form.** Arrays that only plain functions pass on stay bare vectors: the object flow leaves those of
  `typed-array-flow.ts` alone. Where it has proven an array nevertheless, a group with it is not a vector.
- **A key that is `undefined`** (`counts[bytes[i]]++`, where `bytes[i]` may be missing) names a property of the array.
  That may be stored or read, but not both, so that nothing can tell that there is none.
- **A field that is `null` first** is read as before: the error comes after the key and the value are evaluated.

Quality criterion: no second lowering of element accesses, and no new kind of value outside `sealed-shapes.ts`.

### Acceptance

- `tests/issue-10028.test.ts`: both backends against Node, and the claims of the analysis against a run.
- The programs above at most 1.5 times as slow as in V8, but for what is explained here.
- Loops over such arrays are divided between threads.
