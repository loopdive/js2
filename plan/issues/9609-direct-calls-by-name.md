---
id: 9609
title: "Calls of plain functions by their names go to typed bodies"
status: done
sprint: current
created: 2026-12-25
completed: 2026-12-27
priority: medium
feasibility: easy
task_type: performance
area: ir
goal: ir-full-coverage
depends_on: [9045, 9582]
---

# #9609: calls of plain functions by their names go to typed bodies

`check(node)` hands an instance over as a dynamic value, and each access in `check` tests it. A method gets the same instance as a
typed reference (#9045), because only calls of members were looked at.

## Implementation Plan

`formOf` (`sealed-invocations.ts`) takes a name as callee too; `steadyCall` then asks what it asks for `Vector.prototype.add(a, b)`:
one function for good, found without an effect. The tests list calls by name apart (`namedCalls`), so the lists of the older tests
stay. What more functions with typed bodies need:

- Arrays of numbers that `source-number-vectors.ts` gives a form of their own keep it across the call (storage kind `numbers`,
  `sealed-calls.ts`).
- The frontend for Python replaces the bodies of some functions after the lowering. `SourceJoin` (`source-join.ts`) says which, and
  they get no second body.
- An array method in a typed body sees a `Symbol.species` that the program stores (`built-ins.ts`).
- A result that is one of several values (`return c ? x : f(x)`) and is a reference goes on as a dynamic value, so that the call
  still gives up the frame (`sealed-results.ts`). Methods had this fault before.

Acceptance: the answers agree with the engine on both backends; nothing measured gets slower. Quality: no second way to choose a
direct call, one storage kind for the arrays in place of special cases by call site, no growth of `from-ast.ts`.

## Result (2026-12-27, against main d2091fe611)

- Acorn, `check:speed`: the same bytes on WasmGC and linear memory.
- `check:speed`, before and after in ms: splay 1.27 and 1.13, a second run 1.28 and 1.19; crypto, Richards, DeltaBlue, ray trace and
  Navier-Stokes within the noise of repeated runs.
- Binary trees, best of 75: WasmGC 7.2 and 6.5; linear memory between level and 9 % faster in two runs.
- Optimized file size of four small programs: at most 0.1 % larger, planets on linear memory 0.7 % smaller.
- Independent review: about 130 programs. It found two wrong results (an empty array literal as argument, the frame of a call in
  `?:`), both fixed with tests.
