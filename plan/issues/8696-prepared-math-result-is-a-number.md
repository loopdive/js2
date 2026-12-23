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
related: [7564, 7687, 8668]
# Not on main yet, so not in `related`: 8778 (members of a number variable), 8797 (a read by an unknown key).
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

Main's #8668 landed while this was under review. Its `answersNumber` says for every question of the provenance that a call of the
unchanged `Math` is a number, with the predicate of the lowering (`realmMathPlan`). That repairs the programs above, so the
third question `"flow"` of the first versions is gone, and so is the check of the methods without a body. What is left:

- **A top-level variable that holds a `Math` result.** Its home is a number since #8668, and a number had fewer operations than
  the dynamic value: `var x = Math.max(3, 9); JSON.stringify(x)` was right before #8668 and is refused on main. from-ast now boxes
  the receiver: `isBoxedReceiver` (`src/ir/dynamic/dynamic-member-keys.ts`) names a number, Boolean or string beside the raw
  externref and the function object it boxed already. The arms that refused ask it: property read, element read and store,
  property store, method call, `delete`, `for…of`, the operand of `JSON.stringify`, a call and `new`. The box is written at the
  use, so a number that is not used so stays an `f64`. This is most of #8778.
- **A number returned as a string.** `function label(v: any): string { return Math.floor(v) as any; }` crashes main since #8668:
  `return[0] type f64 not assignable to declared result string`. from-ast names such a mismatch in a store and an argument, but
  not in the return of a declaration; there the rule against implicit flows was the only guard. The rule now also refuses a
  number that an assertion returns as a `string` or `boolean`. Every program it refuses crashed.

### Why the question `"flow"` is gone

It would give a top-level variable with a `Math` result the dynamic value again. On main such a variable is a number, and
programs use that: `var k = Math.floor(4.5); function f() { let s = 0; s += k; return s; }`. Of 138 programs with top-level numbers
15 are right only with the question and 15 only without it. Boxing the receiver keeps both.

### Acceptance

- The programs above answer what JavaScript answers; a `Math` that is a parameter or that the program writes is unchanged.
- No program that main compiles and answers correctly is refused or traps.
- Quality: one predicate says which receivers are boxed, no arm for numbers beside the one for the dynamic value.

## Result

Measured 2026-12-23 on this branch against main 295ffe8b08.

- 873 programs, each compared with Node on main and here: 291 are right only here, none is right only on main. 178 of them ran
  on the final source, the other 695 before the last cleanup, which folds the new arms into helpers.
- `scripts/prepared-byte-identity.mts`: all 805 rows are the same as on main.
- 21 TypeScript modules whose function returns something else than it declares: 11 crash the compiler on main and are an abort of
  that one function here, ten are unchanged. Of 23 more in other positions (closures, methods, generators, other result
  types) one changes, from a crash to the abort.
- `tests/issue-8696-math-result-is-a-number.test.ts`: 35 rows. 14 of the first 32 fail on main; the last three were not run there.
- Run time was not measured: no program that compiled before changes.
- Mutation check: ten of eleven changes to the new code fail a row. Not caught: without the condition that the returned number stands
  under an assertion, all rows pass.

Left open, the same on main:

- **`Math.floor` beside a read by an unknown key** (#8797): in a program with `a[i]` no `Math` method is a number, so
  `i = Math.floor(v)` ends at the named abort `assignment to "i" (f64) got dynamic`. A binary search fails this way.
- A mismatch in a return is still a crash where the flow rule does not run or does not see a number: `return 2 as any` in a
  function without a dynamic value, `return (c ? 1 : 2) as any`, `return "a" as any` from a `number` or `boolean` function.
  Follow-up: from-ast names it, as it does for a store; the line in the flow rule then goes.
- `Number(v)` counts as a number only as the stored value itself (`converts`): `x = Number(v) + 1` and `const y = Number(v); x = y`
  are refused, `x = Math.floor(v) + 1` works. `answersNumber` could take the conversions too.
- Two programs that were right before #8668 are refused on main as a whole: a function that stores the result of a method
  without a body (`s = Math.sin(v); return s;`, 14 methods), and `s = Math.floor(v); return Math.sin(s);`
  (`intrinsic math.sin needs callable provider materialization`). Before, only that function was refused. A refusal at the
  store would lose functions whose `Math.sin` a later pass removes; it belongs after the middle end, or the methods get bodies.
- `Math.floor = function () { return "p"; }; function g(v) { var x = 1; x = Math.floor(v); return x; }` ends at the named
  abort `assignment to "x" (f64) got dynamic in g`.
- `var top = Math.floor(2.5); function f(Math) { … }` is refused: `identifier "Math" is not in scope in <module-init>`.
  One parameter named `Math` takes the global away from the whole program.

## Reviews

- **First review** (4202858130): the first version changed results and variable homes and lost 22 programs. Corrected with the
  question `"flow"`, now replaced as described.
- **Second review** (2b54a19adc), about 400 untyped programs and 470 random functions without a regression, four findings:
  1. The crash of `return Math.floor(v) as any` in a `string` function: corrected, and on main too. The refusal in from-ast is
     left open above.
  2. `Math.floor` beside `a[i]`: listed above, #8797. The other program it named, `const x = Math.floor(2.5)` at top level and
     `y = x` in a function, works since #8668.
  3. A wrong sentence in the comment at `Question` ("the dynamic value, which every use of them accepts"): gone with the
     question.
  4. Two mechanisms, `converts` and the walk: listed above.
- **Third review** (the merge with main d80713a39e), about 1,300 programs on each side: no wrong answer, and one program that main
  runs and this change does not. A function that nothing calls holds `x.foo` for a number `x` and the hash loop of #8787. On main
  the abort for `x.foo` hid the crash of that loop; now the program is refused, as it is on main without the `x.foo`. It goes with
  #8787.
