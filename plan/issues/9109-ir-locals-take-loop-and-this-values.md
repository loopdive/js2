---
id: 9109
title: "IR: a local that starts as a number takes what a for-of loop or a member of `this` answers"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: for-of, this
es_edition: ES2015
goal: ir-full-coverage
related: [7687, 8049, 9019]
assignee: "ttraenkler/claude-number-types"
origin: "Found by the review of #9019, 2026-12-24"
---

# #9109 — locals that take the values of a loop or of `this`

The Prepared path refused ordinary JavaScript:

```js
let sum = 0;
for (const v of list) sum += v; // compound assign RHS has no numeric carrier (got dynamic)

largest() {
  let max = this.items[0] * 1;
  max = this.items[1]; // assignment to "max" (f64) got dynamic
}
```

A local created with a number gets an f64 slot unless a later store is known to be the dynamic value
(`source-dynamic-locals.ts`). Two sources of dynamic values were not known: the variable of a for-of loop, when the
checker infers a type for it, and `this` in a method, which counted as typed.

## Implementation Plan

- `src/ir/dynamic/source-dynamic-locals.ts`: on the native dynamic lane the head of a for-of loop holds the dynamic value.
  The head of a for-in loop stays a string.
- `src/ir/dynamic/source-dynamic-provenance.ts`: every `this` is the dynamic value for a user in its function, not only
  the one of a plain function. This removes `isAmbientThis` from `this-binding.ts`, which nothing else used.
- Acceptance: the programs of the test answer what Node answers on both backends; no program that compiled before
  changes by a byte.
- Quality: one branch and one helper less; no new question.

## Result

2026-12-24, on 91187224: of 179 different programs of earlier issues and reviews, compiled as JavaScript for standalone
by main and by this change, 173 give the same bytes or the same refusal, 5 compile only with the change, and 1 is still
refused but with one reason less. The speed of what compiled before is therefore unchanged.

89 older test files of the Prepared path (issues 7354, 7500, 7687, 8049, 8135, 8369, 8378, 8532, 8856, 8941): 2,424 tests
pass, the same 22 fail as on main.
