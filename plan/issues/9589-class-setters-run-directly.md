---
id: 9589
title: "A setter keeps the instances of a class general objects"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: ir-full-coverage
depends_on: [9512, 9530, 9547]
related: [9150, 9045]
---

# #9589: A setter keeps the instances of a class general objects

## Problem

#9512 lets a class with getters have structs, and refuses one with a setter. `Quaternion` and `Euler` of three.js have a pair for
each component (`get x() { return this._x; } set x(v) { this._x = v; this._onChangeCallback(); }`), so all that rotates stays a
general object, with a lookup by name for each field.

The analysis also takes a store `a.x = 1` for a new property of `a`, although the setter runs instead. A class whose setters are used
from outside is refused for that alone: "`x` can change in the prototype".

## Implementation Plan

- `object-flow/objects.ts`: `onlyGetter` becomes `onlyAccessors`, which gives the getter and the setter that are all a prototype has.
  An object remembers which properties code defines in it (`definesItself`: class fields, members, `super.x = …`), as opposed to
  storing under the name.
- `object-flow/sealed-layouts.ts`: `fieldNames` leaves out a name that is only stored and that every instance finds as an accessor of
  a class. `settledPrototypes` moves here from `sealed-constructors.ts`, since both need it.
- `object-flow/program-flow.ts`: `define` beside `store`, for a property that code creates: it runs no setter. Before, the definition
  of `set x` ran the setter on the prototype, which so seemed to get all fields that it stores.
- `sealed-layouts.ts`: `accessorsAbove` is the one lookup of an accessor for both users. The class must be certain to define it: a
  computed name that can be one of several is none.
- `sealed-constructors.ts`: `getters` becomes `accessors`, one map for both.
- `sealed-facts.ts`, `sealed-private-names.ts`: an access has the getters that a read runs and the setters that a store runs, each
  only where the source reads or stores. A private pair is one element (`elementOf`).
- `sealed-members.ts`: a place is a slot or an accessor; `write` runs the setter with the existing `runBody`.

Acceptance: answers as in the engine for pairs, single accessors, parents, compound stores, patterns, loop heads, and for objects that
get the property themselves; no claim of the facts is wrong in a run (`checkStructs`); no second path beside the one for getters.

## Result

three.js math (0.185.1, class declarations), ms for one warm call, Node 25.9, 2026-12-25:

|                  | before (#9547) | after |  V8 |
| ---------------- | -------------: | ----: | --: |
| matrix, WasmGC   |            3.5 |   3.2 | 0.8 |
| vector, WasmGC   |            8.2 |   2.8 | 1.6 |
| matrix, linear   |            2.6 |   1.8 | 0.8 |
| vector, linear   |            8.1 |   3.0 | 1.6 |

"Vector" is the round that rotates by quaternions. Still general: accessors made with `Object.defineProperty`, and those whose body has
no direct form (`arguments`, a function inside).
