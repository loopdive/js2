---
id: 9666
title: "A default inside a parameter pattern reads the enclosing function's variables"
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
goal: npm-library-support
related: [8489, 9612]
---

# #9666: A default inside a parameter pattern reads the enclosing function's variables

## Problem

`const d = 1; const f = ({ b = d }) => b;` inside a function: the IR path refuses the inner function ("identifier "d" is
not in scope"), and the compiled program throws where it is reached (main a2ba4c3d04). The same holds for a computed key
in the pattern (`({ [k]: v }) => v`) and for every kind of inner function. A module that is loaded on demand is such an
enclosing function, so eslint's `FlatConfigArray` and `Linter` classes could not be constructed.

`analyseClosureCaptures` looked for captured variables in the body and in the default of a whole parameter, but not in the
parameter's pattern. `parametersReferenceOwnThis` had the same gap for `this` (`m({ b = this.q })`).

The search for free names also took the key of `{ x: b }` for a read of an outer `x`. If that `x` is a variable that is
written, the inner function was refused: on main for a declaration in the body, and it would now be for every parameter.

## Implementation Plan

- `src/ir/functions/closure-captures.ts`: the pattern of a parameter is code of the closure like its default. A pattern's key is no
  reference (`isPropertyKeyName`, which exists).
- `src/shared/body-references-own-this.ts`: the pattern counts for `this` as well.
- Code quality: one list of the closure's code instead of two steps; no new arm.
- Acceptance: `tests/issue-9666.test.ts`; the programs of `scripts/prepared-byte-identity.mts` stay byte-identical.

## Result

The cases of the test answer as in Node. In eslint two of the eleven places that would throw at run time had this cause.
