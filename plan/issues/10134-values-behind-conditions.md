---
id: 10134
title: "Behind a condition, a variable is what the condition leaves"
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
related: [8944, 9067, 10049, 10051, 10133]
---

# #10134 — Behind a condition, a variable is what the condition leaves

## Problem

```js
function hash(o) {
  if (o === null) return "null";
  else if (o === undefined) return "undefined";
  else if (typeof o === "number") return "num-" + o;
  return counterHash.call(o);
}
```

The object flow gave `o` the same types at each place. So `counterHash` could get `undefined`, a sloppy function then finds
the global object in its `this`, and a store in `this.hash` could replace the global function `hash`. In Octane's
EarleyBoyer all global functions counted as unknown for that reason, and no object of the program got a layout.

## Implementation Plan

- New `tested-values.ts`, beside `conditions.ts`: `TestedValues.at(name, value)` leaves out the types that the conditions
  before `name` exclude. It finds them on the way up from the name: the branches of `if`, `?:`, `&&` and `||`, and an earlier
  `if (c) return;` in the same block. The way ends at the function's border.
- Conditions: comparisons with null and undefined, `typeof x === "…"`, `x` itself, `!`, `&&`, `||`.
- Only for a parameter or a `var`, `let` or `const` that its declaration alone gives a value (`Names.onlyDeclarationOf`), and
  that no other code can store in. So no store can lie between the condition and the read.
- The analysis does not say of every value that it can be undefined. Once it has found all else (`hasAll`), a read behind
  conditions that leave nothing over all calls gets what the variable holds, as before: storage and reads of a variable
  need one type, also in code that never runs. Where only primitives are left of more, undefined is one of them.
- Reuse: `typeofComparison`, `typeofOf`, `leavesEarly`, `isPrivate`, `EQUALITY_OPERATORS`, `isUnshadowedUndefined`.
  `NEGATED_EQUALITIES` moves from `number-buffer-lowering.ts` to these. `evaluation.ts` gets one call.

## Result (2026-12-27, on the branch of #10133)

The analysis of EarleyBoyer as a script ends after 3,400 calls and 1.8 seconds; without this change it stops at 2,000,000
calls without a result. Its pairs still have no layout, as other causes are left.

Acceptance:

1. `tests/issue-10134-values-behind-conditions.test.ts`: what is left behind 15 conditions, 14 programs where nothing may be
   left out, 17 programs whose calls Node confirms, and 13 compiled programs, one of which gets a layout by it.
2. The speed guard's programs keep their speed.
