---
id: 9547
title: "Constructors with default parameters have no structs"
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
depends_on: [9445]
related: [9045, 9150, 9373]
---

# #9547: Constructors with default parameters have no structs

## Problem

`class Vector3 { constructor(x = 0, y = 0, z = 0) { … } }` is refused by `isTypable` (`sealed-callables.ts`), because a parameter
has an initializer. Every class of three.js that holds numbers is written that way, so #9150 changes nothing for three.js: its
instances stay general objects, and each field goes through the lookup by name.

Measured on aedcbb7a7b (branch of #9445), 2026-12-25, Node 25.9, one warm call, three.js 0.185.1 reduced to its math classes as
class declarations: 10,000 matrix rounds take 38 ms and 50,000 vector rounds 64 ms on WasmGC; V8 needs 0.8 and 1.6 ms.
With the defaults moved into the bodies by hand it is 3.6 and 9.0 ms.

## Implementation Plan

- `sealed-callables.ts`: a parameter may have a default that needs only names of the top level and parameters before it, and stores
  in none. What a call passes is typed before the default (the analysis keeps both), what the body reads after it.
- `sealed-values.ts`: one test for undefined over all storages, which says so where the storage excludes it.
- `sealed-locals.ts`: `orDefault` takes the default behind that test, so a number that is always given costs nothing.
- `from-ast.ts`: `liftSealedBody` binds its inputs in a function of its own, `bindSealedInputs`, through the existing `scaffoldBinding`.
- `liftSealedEntry` moves from `from-ast.ts` to `sealed-calls.ts`, beside `callFromEntry`, which it wraps.
- `lifted-helper-function.ts`: the entry of a closure states the length that its defaults leave, as other closures do.
- Reused: `placesIn` for the accesses in defaults, `lowerDynamicStoreOperand`, `intoContent` and `fromContent`. `sealedBodies` and the
  parameters after a default share `passedStorage`.

Acceptance: answers as in the engine for missing, undefined and null arguments, order and effects of the defaults; no claim of the
facts is wrong in a run (`checkStructs`); the three.js math is as fast as with the defaults in the bodies; the change has no second
way to bind a parameter.

## Result

| ms, one warm call | before | after | defaults moved by hand |
| ----------------- | -----: | ----: | ---------------------: |
| matrix, WasmGC    |     38 |   3.6 |                    3.8 |
| vector, WasmGC    |     64 |   8.4 |                    8.4 |
| matrix, linear    |     36 |   2.9 |                      - |
| vector, linear    |     56 |   8.7 |                      - |

Still general: a default with a function, a class, `this`, `arguments`, a store, or a name that the function declares at or after the
parameter. three.js itself needs more before it gains: the getters and setters of `Quaternion` and `Euler` (setters keep a class
general), and class expressions with a name of their own (`var V = class _V { … }`), which esbuild makes of its classes.

## Review

An agent with fresh context ran about 125 programs against the engine. It found one regression: a private name in a default
(`constructor(a = A.#n)`) was not refused, because `isClassCode` looked in the body only. Fixed, with tests. `orDefault` stays beside
`lowerDynamicDefault`: the test for undefined and the slot of a proven type are not those of a dynamic value.

## Tests

`tests/issue-9547-sealed-defaults.test.ts`.
