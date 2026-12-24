---
id: 9136
title: "Prepared path: keys that convert to a Symbol, computed keys on primitives, and a species that is no constructor"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
es_edition: ES2015
goal: ir-full-coverage
sprint: current
related: [7934, 8577, 8108, 9116]
---

# #9136 — Symbol keys, computed keys on primitives, species

## Problem

Three operations on the Prepared path stopped the program at run time (52 ES2015 files probed on 2026-12-24, main with
the open branches of #9082, #9103, #9111 and #9116):

- `o[k]`, `o.hasOwnProperty(k)`, `{ [k]: 1 }` and the like, where `k` is an object whose `toString`, `valueOf` or
  `@@toPrimitive` answers a Symbol (6 files).
- a write of a computed key to a number, a Boolean, a Symbol or a string (2 files).
- an Array method whose `constructor[Symbol.species]` is a built-in function without [[Construct]] (5 files).

## Implementation Plan

- `dynamic-value-chains.ts`: `propertyKeyOf` is ToPropertyKey as the specification writes it: ToPrimitive with hint
  string (`primitiveOf`), then the Symbol itself or the ToString. It replaces `keyTextOf`, which had a conversion of its
  own that could answer a text only.
- `dynamic-member-access.ts`: an access by such a key goes to the arm of its kind. Reads and writes of a primitive are
  functions of their own (`computedPrimitiveRead`, `computedPrimitiveWrite`), and the constant and the computed write
  share `primitiveSet`.
- `dynamic-array-species.ts`: `unlessBuiltinSpecies` asks `whereConstructor` before it aborts.

Acceptance criteria: the 13 files pass and none is lost; one ToPropertyKey for every caller; no second copy of the write
through a primitive's prototype.

Not covered: a string key read off a primitive whose prototype the program does not hold stays the run-time abort, since
it may name a built-in member.
