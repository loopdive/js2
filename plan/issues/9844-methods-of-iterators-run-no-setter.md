---
id: 9844
title: "The object flow follows setters for properties that the language creates, without end"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: generators, accessors
goal: spec-completeness
related: [8869, 9310, 9765]
---

# #9844: The object flow follows setters for properties that the language creates, without end

## Problem

`test/built-ins/Iterator/from/iterable-primitives.js` passed on main 22cf5e6fa3 and stops the compiler since PR 9310
(4bf327fb46): "Maximum call stack size exceeded". Measured on 2026-12-26 with `TEST262_COMPILER_PATH=ir`, and listed in
CI's report of main b9e4d8837a.

The object flow gives the result of a generator its methods `next`, `return` and `throw` with `store`, which is an
assignment: it runs the setters that the prototypes may have. In a program whose keys are not all known, the generator
stored at `Number.prototype[Symbol.iterator]` counts as such a setter. Running it makes a result again, and so on.

## Implementation Plan

- The language creates these properties; it does not assign them (CreateDataProperty), so no setter runs. The analysis has
  that operation already, `ProgramFlow.define`. `Machine`, what the tables of built-ins ask of the analysis, gets it too.
- Use it wherever a built-in fills an object it has just made: iterators and their steps, matches of a RegExp, errors,
  property descriptors, `Object.fromEntries`, `Promise.withResolvers`, `raw` of a template. The same holds for
  `Object.defineProperty` and for the keys of a Map, which are no property at all. `store` stays where the language
  assigns: `Object.assign`, `Reflect.set`, `length`.
- Left out: a spread or rest of an object shares its copy with `Object.assign`, and `lastIndex` of a RegExp counts as
  assigned. Both only look at more setters than run.

**Quality.** No new mechanism and no depth limit: the wrong operation is replaced by the right one.

**Acceptance.** The test262 file passes, its neighbours keep their verdicts, and the 805 programs of
`scripts/prepared-byte-identity.mts` compile to the same bytes.
