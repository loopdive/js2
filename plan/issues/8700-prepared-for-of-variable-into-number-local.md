---
id: 8700
title: "Prepared path: a number local that takes the variable of a for-of loop, or a top-level var, is refused"
status: ready
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: s
complexity: S
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: loops
goal: ir-full-coverage
sprint: Backlog
related: [7687, 8049]
# Not on main yet, so not in `related`: 8369 (number vectors), 8532 and 8609 (results of calls; both in PR 8539).
---

# #8700 — `for (const z of [1, 2, 3]) m += z` is refused on the Prepared path

## Problem

Measured on main 4d55a254a3 (2026-12-23) with `compilePreparedBenchmark` over an untyped JS module, `standalone`:

| Body of `h(n)` | JavaScript | Prepared |
| --- | ---: | --- |
| `let m = 0; for (const z of [1, 2, 3]) { m += z; } return m;` | 6 | refused: `compound assign RHS has no numeric carrier (got dynamic)` |
| `let m = 0; for (const z of [1, 2, 3]) { m = z; } return m;` | 3 | refused: `assignment to "m" (f64) got dynamic` |
| the same with `let z`, or over `const a = [1, 2, 3]` | 3 | refused, the same |
| the same with `var z` | 3 | 3 |
| `s += k` with `var k` of the module, written by a function | 3 | refused, as the first row |

`linear` refuses all of them earlier, because it has no array literal and no dynamic value on this path.

A sum over an untyped parameter, an element (`s += a[i]`), a member (`s += o.p`), a call (`s += id(i)`) and a callback's
parameter compile and answer right.

## Cause

`source-dynamic-locals.ts` decides which local holds the dynamic value. It asks of each store whether the stored value
may be dynamic as the function shows. For `z` it answers from the declaration: no initializer, and
`isLoopHead(declaration)` exempts it from "starts as `undefined`", so `z` counts as typed. `lowerForOfStatement`
(`from-ast.ts`) however binds the head of every loop over a dynamic value, a string or an array of the realm to the
dynamic value (`lowerForOfDynamic`). `m` stays an `f64` slot and the store of a dynamic value into it is refused.

A `var` head works because a hoisted `var` always holds the dynamic value.

The module variable is another question: its home is an answer of the whole program, which the module's head comment
excludes on purpose (#7687). #8049 lists it under "Left open".

## Implementation Plan

1. In `source-dynamic-locals.ts`, split `isLoopHead`: a for-in head stays as it is (a string key), a for-of head
   `carries` where the loop binds the dynamic value. The answer comes from the loop's iterable, not from the checker's type
   of `z`: on the lane with a dynamic carrier it is dynamic unless `from-ast.ts` takes the `vec` arm. Give that rule one
   predicate next to `lowerForOfStatement`'s dispatch and ask it in both places.
2. No change in `from-ast.ts`'s stores: once `m` is widened, `m += z` is the dynamic `+`, as for `s += a[i]`.
3. The module variable (`s += k`) is not part of this fix. It needs the program-wide answer in the function's
   question, which can widen a local on a guess. #8532 does that for the result of a function declaration, and #8609 plans it
   for a closure; follow their form.

Size: about ten lines and one predicate. The number vectors of the linear work (#8369) replace the same question for arrays
of numbers. If they land first, the predicate must answer "typed" for a loop over a number vector.

### Acceptance

- The first four rows answer what JavaScript answers on `standalone`; mixed elements (`[1, "a"]`) give the string sum.
- `scripts/prepared-byte-identity.mts`: only programs with such a store change.
- A typed module (`const a: number[]`) keeps its `f64` sum; measure a sum over an array before and after.
- Quality: one rule for "this loop binds the dynamic value", asked by the analysis and by the lowering.
