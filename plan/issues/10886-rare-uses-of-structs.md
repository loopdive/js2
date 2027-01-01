---
id: 10886
title: "An object with fixed fields answers rare questions too"
status: done
sprint: current
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
goal: performance
depends_on: [10885]
related: [10757, 10187, 10751, 9664]
layer-budget-allow-middle:
  count: 120
  reason: "2027-01-01: where structs keep late properties, read-only fields and their order are new; step 3 of #10757"
layer-budget-allow-built-ins:
  count: 3
  reason: "2027-01-01: a conversion needs the object and the place where its methods are looked up"
---

# #10886: An object with fixed fields answers rare questions too

Step 3 of the design in #10757 (animation in three.js).

## Problem

With step 2 (#10885) the analysis knows every key that `PropertyBinding` uses. The classes of an app with animation still
got no fixed fields, because one rare use anywhere in the program refused a class altogether:

| Use in three.js | Example | Why it was refused |
| --- | --- | --- |
| A store under a name that is read-only | `targetObject.position = …`, where `position` is made by `defineProperties` | the field has more than one definition |
| A number as key of an instance | `dest[i] = source[i]`, where `dest` is an array or a `Vector3` | the access was "on purpose" if no array came there |
| A property that is missing at first, under a computed name | `targetObject[name] = value` with `name` `"needsUpdate"` | no slot, and the console shows properties in their order |
| A conversion | `data[i] = vector`, an operator on an instance | a class with any symbol property was refused, a typed array's store asked for every conversion |

## Implementation Plan

- Read-only fields: `AbstractObject.isReadOnly` (from the one definition of `own-definitions.ts`), `Field.isReadOnly`. Only
  the first store gets to the slot. Any other throws the TypeError of an ordinary object, or does nothing in sloppy code.
- Elements: `general-uses.ts` refuses an indexed access only where all receivers are instances of one class.
- Late properties: `object-flow/start-order.ts` (new) tells which names an object gets late and only under computed keys.
  They go into the object that already holds the elements (`classes/element-holders.ts`, taken out of
  `indexed-instances.ts` and `sealed-members.ts`). The console gets them from there, in the order of an ordinary object.
- Conversions: `sealed-conversions.ts` asks for what stands under a symbol as it asks for `toString` and `valueOf`;
  `@@toPrimitive` is looked up at the prototype and runs on the struct. A store in a typed array counts as an operator.
- Quality: one module for the holder of elements with all that reads and makes it, one for the order of the fields, no
  name of three.js, no second way to store beside a struct.

## Result (2027-01-01, on step 2's branch)

The unchanged app with animation (seven tasks, bundled with esbuild). Best ms of a task, Node 25, one after the other on
a quiet machine:

| Task | V8 | WasmGC before | WasmGC | linear before | linear |
| --- | --- | --- | --- | --- | --- |
| Matrices | 0.77 | 37.2 | 0.71 | 29.2 | 0.75 |
| Vectors and quaternions | 1.60 | 46.7 | 1.45 | 39.5 | 1.72 |
| Scene graph | 2.29 | 37.9 | 3.14 | 31.3 | 2.22 |
| Geometry | 0.71 | 11.9 | 0.94 | 10.9 | 0.87 |
| Raycast | 3.37 | 149 | 5.74 | 121 | 5.70 |
| Frustum culling | 0.58 | 18.4 | 1.22 | 16.2 | 1.38 |
| Animation | 0.42 | 9.10 | 2.79 | 7.96 | 2.56 |
| Geometric mean, V8 = 1 | 1 | 27.5 | 1.67 | 23.3 | 1.63 |

"Before" is the head of PR 10639 (56588dc6cf); all results equal V8's. The module shrinks from 2.89 to 1.49 MB on WasmGC
and from 4.10 to 2.06 MB on linear memory, and compiles in 67 instead of 72 s, and in 74 instead of 78 s.

A review asked where the solution is narrower than it has to be. Who stores a property was kept three times (all
property accesses, whether anything else, whether it is spelled), and read-only fields beside the definitions that they
are part of: now there is one record of each. What is left to widen is in #11000.
