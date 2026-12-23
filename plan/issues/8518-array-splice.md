---
id: 8518
title: "Array.prototype.splice on the Prepared path"
status: done
completed: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
priority: high
feasibility: medium
reasoning_effort: medium
horizon: s
sprint: Current
task_type: implementation
area: ir
language_feature: array-methods
goal: ir-full-coverage
related: [8409, 8512]
depends_on: [8512]
# 2026-12-22: one name in NATIVE_ARRAY_PROTOTYPE_ALGORITHMS (#8518). The catalog is the list itself; there is nothing to
# split.
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8518 -- Array.prototype.splice on the Prepared path

## Problem

On main 8e571d10f4 the Prepared path has no `splice`: `a.splice(1, 1)` is refused ("dynamic operation js.closure.call:2
in a program that creates no function value"), or traps without a name in a program that holds a function.

## Implementation Plan

- `dynamic-array-splice.ts` (§23.1.3.31), of steps that exist: the removed elements are slice's copy (`copyRange`, which
  both call), the elements behind them move with shift's `moveElement`, the items are Set by
  push's `setArguments`, which leaves `insertArguments` for this. The number of arguments decides about an absent
  `start` or `deleteCount` (`passedArgument`).
- `callArguments` gets the position of the first argument it visits, since the items stand behind two others.
- Quality criterion: no second copy of a move, of a copied element or of the walk over arguments.
- Correctness: every shape of start, count and items, holes, the order of reads, writes and deletions, the answered
  Array, and the errors of frozen, sealed and fixed-length receivers answer as node.

## Result

Measured 2026-12-22 against main 8e571d10f4, so the figures hold #8512 as well.

- The three programs of `tests/issue-8518.test.ts`, some forty calls, agree with node.
- 89 test262 files (the directory of `splice` and every other file that calls `.splice(`), real harness: 4 pass before,
  70 after. 66 gain the pass, none loses it.
- Of the 19 others 7 need a species constructor the realm does not run, 3 the call of a Proxy, 3 a built-in the realm
  cannot call through a value, 2 a second realm, and 4 do not compile for reasons outside `splice`.

Measured again 2026-12-23 after merging main c4b60d2dd7, which runs species constructors (#8441), on the 98 files
outside `Temporal` that call `.splice(`: 79 pass, none of main's passes is lost. Of the seven that needed a foreign species one is
left, `property-traps-order-with-species.js`, whose constructor answers a Proxy.

### Cost

Each call visits every element behind the first removed one, in the array's property table: about 0.2 microseconds an
element. Ten calls after filling an array of n elements, best of three runs on a loaded machine, the fill taken off:

| Call | n = 1,000 | n = 16,000 |
|---|---:|---:|
| `splice(0, 1)` | 0.25 ms | 3.1 ms |
| `splice(n / 2, 1)` | 0.1 ms | 2.0 ms |
| `splice(n / 2, 0, x)` | 0.1 ms | 1.9 ms |

For comparison `shift`, which the realm does itself, takes 0.7 ms at 16,000. A loop that splices a long array element by
element is quadratic; dense storage (#8409) is the cure here as for `shift`.

### Not covered

- A species constructor that answers a Proxy and a redefined `Array[Symbol.species]` abort by name. Any other foreign
  species is answered since #8441 runs species constructors.
- `splice` on a String or a Proxy aborts by name.
- `a.splice(1, 1, ...xs)` is refused at compile time, as every spread in a call through a value (#8316).
