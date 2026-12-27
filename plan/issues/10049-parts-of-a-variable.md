---
id: 10049
title: "A variable that code reuses for something else has separate values"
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
related: [8839, 9045, 9099]
---

# #10049 — Parts of a variable

## Problem

Minifiers give several variables one name where their uses do not overlap:

```js
for (r = 0; r < n; r++) list[r] = 0;
r = body.position;
r.x += 1;
```

The object flow (`src/ir/analysis/object-flow/`) kept one value per variable. So `r` was a number or an object at every
use, `list[r]` could be any property of `list`, and what `list` holds could be anything. In Octane's Box2D this is one of
four causes that leave all 62 kinds of objects without a fixed layout.

## Implementation Plan

- `stores-found.ts` (new): which stores of a local each read can find. It walks the order of evaluation and the exact jumps
  of one function: loops until nothing changes, `switch`, labels, `try`. Pure syntax.
- `variable-parts.ts` (new): stores that one read can find together belong together, and so do these reads. Such a group is
  a part of the variable. Only for variables and parameters that a single function uses and that only code which spells
  the name can reach (no direct eval, no `with`, no writable `arguments`).
- `locals.ts` (new): the places of a file that mean a variable, found once per name.
- `names.ts`: one cell per part. What a declaration holds is the join of its parts, so storage does not change.
- Reuse: `first-store.ts` (#9099) had a walk of its own that treated every loop, `switch` and `try` as opaque. It asks
  `stores-found.ts` now, and is 20 lines instead of 150.
- Two compile errors on main, found on the way. Both concern code that the facts say nothing gets to, where a number stood
  for an object or a text: `intoContent` (`sealed-values.ts`) and `coerceReturnValue` (`from-ast.ts`).
- Quality: one walk for both questions. The operators that skip their right side stood in three files, and are in
  `src/shared/short-circuit-operators.ts` now.

## Result (2026-12-27, on the branch of #10022)

A small program that counts with `r` and then takes an object with it: 22.0 ms before, 11.4 ms after (Node 25.9, best of 7).
Acorn, DeltaBlue and RayTrace keep their bytes (`check:speed`). Octane's Box2D gets no faster by this alone: the other three
causes have issues of their own.

A review with fresh context found six faults in the first version of the walk, all in rare code: a default of a parameter
or in a pattern counted as always run, `r += (r = 1)` lost its own store, a nested pattern ran before its default, and
`var r` in `catch (r)` stores in the parameter. All are fixed, and the random functions have such code now.

Acceptance:

1. `tests/issue-10049-variable-parts.test.ts`: the parts of small functions; 500 random functions, where each value that a
   read finds at run time was stored in the read's part; compiled random programs against the JS engine. Fourteen faults
   planted in the walk fail it.
2. Compile time, size and speed of the Octane programs with layouts stay the same.
