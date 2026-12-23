---
id: 8696
title: "Prepared path: a number variable that takes the result of a Math method is refused in an untyped module"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
assignee: ttraenkler/claude-linear-neutral
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: math
goal: ir-full-coverage
sprint: current
related: [7564, 7687]
---

# #8696 — `x = Math.imul(x, 7)` is refused on the Prepared path

## Problem

```js
export function hash(n) {
  let x = 2166136261;
  for (let i = 0; i < n; i++) { x ^= i; x = Math.imul(x, 16777619); }
  return x >>> 0;
}
```

On main 4d55a254a3 the function has no body on the Prepared path (`standalone`): `a dynamic value flows into number
without a conversion (BinaryExpression)`, or for another order of the lines `compound assign RHS has no numeric carrier`.
In a program that is run anyway this is the trap at the call. The same for `Math.max`, `Math.floor`, `Math.clz32`,
`Math.sin` and every other method; `const x = Math.imul(a, b)` and `s += Math.imul(a, b)` work. `linear` compiles it and
is right, because it has no dynamic value on this path.

## Cause

`source-dynamic-provenance.ts` answers whether an expression may be the dynamic value. A call of anything but a source
function "may be", so the result of a `Math` method counts as dynamic although `lowerRealmMathCall` always gives an
`f64`. The rule against implicit flows then refuses the store into a number.

## Implementation Plan

- `callCarries` in `source-dynamic-provenance.ts` first asks `realmMathPlan` (`realm/realm-static-call.ts`, now
  exported), the predicate the lowering itself uses: `Math` is the unchanged global, its member folds, the method has a
  numeric plan. Such a call answers a number. No second list of methods.
- `sourceDynamicProvenance` takes both answers of `RealmGlobals` instead of only `isPristineGlobal`.
- What follows by itself: a top-level `var` whose stores are all numbers gets the number home, and an unannotated function
  that returns a `Math` call has a number result.

### Acceptance

- The programs above answer what JavaScript answers; a `Math` that is a parameter or that the program writes is unchanged.
- Quality: the analysis and the lowering ask one predicate.

## Result

Measured 2026-12-23 on this branch against main 4d55a254a3.

- The hash of the problem compiles and gives 581859880 for `n = 3`, as JavaScript does and as `linear` did before. The
  module has 24,151 bytes; before, the function was refused.
- A function that worked before is smaller: `const x = Math.imul(n, 3); let s = 0; s += Math.floor(n / 2); return x + s;`
  went from 24,117 to 23,943 bytes, because its result no longer boxes.
- `scripts/prepared-byte-identity.mts`, 805 programs: one row changes, 42, from 5,850 to 5,852 bytes. There
  `function k() { return Math.abs(x); }` now answers an `f64` instead of a boxed number. The two bytes are its function type.
- `linear`: the two modules above keep their bytes (566 and 194).
- Without the rule four of the seven tests fail. With a rule that trusts every `Math` the test with a replaced
  `Math.floor` fails.
- Run time was not measured: nothing in a loop changes for a function that compiled before, except that a box is gone.

Left open, the same before this change:

- `Math.floor = function () { return "p"; }; function g(v) { var x = 1; x = Math.floor(v); return x; }` ends at the named
  abort `assignment to "x" (f64) got dynamic in g`.
- `var top = Math.floor(2.5); function f(Math) { … }` is refused: `identifier "Math" is not in scope in <module-init>`.
  One parameter named `Math` takes the global away from the whole program.
