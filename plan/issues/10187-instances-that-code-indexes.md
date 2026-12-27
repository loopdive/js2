---
id: 10187
title: "An instance keeps its struct where code that indexes arrays gets it"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [8948, 9115, 10154, 10182]
---

# #10187 — An instance keeps its struct where code that indexes arrays gets it

## Problem

```js
conf_set[i + 5] = conf_set[4];
```

Octane's EarleyBoyer is Scheme compiled to JavaScript. Its vectors are arrays and its pairs instances of
`function sc_Pair(car, cdr)`, and a vector holds pairs. For the analysis `conf_set` can be either, so every pair was an
ordinary object: "property whose name is not spelled". No pair is ever indexed.

## Implementation Plan

- **What is refused stays refused** where anything needs the list of the properties (`for … in`, `Object.keys`, `in`,
  `delete`, built-ins), or a key can be any text. `AbstractObject.list` gets the key where an access of the file's own code
  is the reason. An index, or a name that ends in a digit (#10154), is no reason any more, unless one of the object's
  fields can have such a name (`tellsElementsFrom`) or an accessor of a prototype does.
- **Only at accesses that arrays reach too** (`general-uses.ts`). An object that code indexes on purpose, such as a table
  `{}`, stays an ordinary object, which is faster there.
- **Lowering:** one new `MemberSite` (`src/ir/classes/indexed-instances.ts`) beside those of fields and arrays. A struct
  has no place for elements. The first store makes an ordinary object that holds them, inherits from the prototype and
  takes the prototype's place in the struct. Every lookup that starts there finds the elements and then the prototype's
  properties, so reads need nothing new, and no struct gets larger. A property `#elements` tells that object from a prototype; where a
  prototype has one by chance, there is no struct.
- **Reuse:** the test for an instance or its prototype was a private method of `SealedMember`; both use `prototypeOr`.
- **Quality:** no site asks twice what the analysis knows; no second kind of layout; no flag on layouts.

## Acceptance criteria

- `tests/issue-10187-indexed-instances.test.ts`: the same answers as the engine, with a struct where the plan says so and
  without one elsewhere.
- EarleyBoyer's unchanged source gets a struct for `sc_Pair`.
- The speed guard's programs (Acorn, DeltaBlue, RayTrace) keep their code.

## Result

With this and the six steps before it, the unchanged EarleyBoyer gets a struct for `sc_Pair`.
