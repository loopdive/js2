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
In a program that is run anyway this is the trap at the call. The same for `Math.max`, `Math.floor`, `Math.clz32` and every
other method; `const x = Math.imul(a, b)` and `s += Math.imul(a, b)` work. `linear` compiles it and is right, because it has
no dynamic value on this path.

## Cause

`source-dynamic-provenance.ts` answers whether an expression may be the dynamic value. A call of anything but a source
function "may be", so the result of a `Math` method counts as dynamic although `lowerRealmMathCall` always gives an
`f64`. The rule against implicit flows then refuses the store into a number.

## Implementation Plan

- `source-dynamic-provenance.ts` gets a third question, `"flow"`: like `"may-carry"`, except that a call which
  `realmMathPlan` (`realm/realm-static-call.ts`, now exported) plans is a number. It is the predicate the lowering itself
  uses: `Math` is the unchanged global, its member folds, the method has a numeric plan. No second list of methods.
- Only the rule against implicit flows (`refuseImplicitDynamicFlows`) asks it, and only about the value itself. Function
  results, the homes of top-level variables and the place a value lands in keep the answer of `carries`.
- `sourceDynamicProvenance` takes both answers of `RealmGlobals` instead of only `isPristineGlobal`.
- A declaration that calls a `Math` method without a body (`callsMathWithoutLeaf`, from the table of providers) keeps the
  old answer.

### Why only the flow rule

The rule runs after the lowering and can only refuse. With an answer that is a number more often it refuses less, so a program
that compiled without a refused body cannot change. The other readers of `carries` choose a representation, and a number
has fewer operations here than the dynamic value. The same shapes with a plain number are refused today:
`function label(v) { if (v < 0) return "neg"; return v * 2; }` has no result contract and refuses the whole program, and
so does `var x = 9; JSON.stringify(x)`. The first version of this change gave the new answer to every reader and moved
programs with `Math` into those refusals. Its review found them; all are test rows now.

### Why the methods without a body are asked

Fourteen methods (`Math.sin` and the like) lower to an intrinsic that no provider fills on this lane. The plan of the module
then refuses the whole program, unless a later pass removed the call. In
`function wave(v) { var s = 0; s = Math.sin(v); return s; }` the flow rule refuses that one body first, and the rest of the
program works. Allowing the store would lose the program for a function that may never run. It is asked of the declaration,
not of the call: in `s = Math.floor(v); return Math.sin(s);` the store that is refused is the one of `Math.floor`.
A refusal of its own for these calls was tried and dropped: it breaks functions whose unused `Math.sin` is removed later,
nine of 31 programs.

### Acceptance

- The programs above answer what JavaScript answers; a `Math` that is a parameter or that the program writes is unchanged.
- No program that main compiles and answers correctly is refused or traps.
- Quality: the analysis and the lowering ask one predicate; the methods without a body come from the table of providers.

## Result

Measured 2026-12-23 on this branch against main 6fa09e99ad.

- The hash of the problem compiles and gives 581859880 for `n = 3`, as JavaScript does and as `linear` did before. The
  module has 24,159 bytes; before, the function was refused.
- `scripts/prepared-byte-identity.mts`, 805 programs: no row changes.
- 240 programs written for this, each compared with Node on main and here: 76 are right only here, none is right only on
  main. The first version lost 22 of them.
- `linear`: the hash and `const x = Math.imul(n, 3); let s = 0; s += Math.floor(n / 2); return x + s;` keep their bytes
  (574 and 194).
- `tests/issue-8696-math-result-is-a-number.test.ts`: of 28 rows, four fail on main and 20 with the first version.
- Run time was not measured: no program that compiled before changes.

Left open, the same before this change:

- A function's `Math` result stored into a number: `function g(n) { return Math.imul(n, 3); }` with `var x = 1; x = g(n);`
  ends at the named abort `assignment to "x" (f64) got dynamic in f`. The result of `g` is the dynamic value, see above.
  The first version accepted it.
- The fourteen methods have no body: a function that stores such a result is refused, and one that returns it refuses the
  program (`intrinsic math.sin needs callable provider materialization`).
- `Math.floor = function () { return "p"; }; function g(v) { var x = 1; x = Math.floor(v); return x; }` ends at the named
  abort `assignment to "x" (f64) got dynamic in g`.
- `var top = Math.floor(2.5); function f(Math) { … }` is refused: `identifier "Math" is not in scope in <module-init>`.
  One parameter named `Math` takes the global away from the whole program.
