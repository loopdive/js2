---
id: 8720
title: "Prepared path: an uncalled function that calls a built-in through a value refuses a program without top-level code"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: function-values
goal: ir-full-coverage
related: [7557, 8737, 8004, 8572, 8612]
---

# #8720 — An uncalled function refuses a program without top-level code

`function never(a) { return a.map(Math.abs); } var x = 1;` does not compile on the Prepared path:
`physical setup cannot be materialized (2 gaps): intrinsic callable js.closure.call:1 …`. The message names neither the
function nor the call. `Boolean(...a)`, `Math.abs.call(null, a)` and `var f = String; f(a)` do the same.
So do `JSON.parse(a)`, `Reflect.construct(a, [])`,
`Promise.resolve(a).then(String)` and, beside any class, every function that calls through a value (reviews of #8572 and
of this issue).

## Cause

Unused top-level variables are blanked out of the source before the units are listed, so this program has no top-level
statement and no `<module-init>` unit. Module-init's prologue is what installs the realm's built-in caller (#7557), and
that caller's closure is what makes the plan reserve the dispatcher. `programDynamicContracts` still announced the
caller, so the function was written with calls of a dispatcher nobody reserves.

## Implementation Plan

Two questions were one flag. Whether a program has a dispatcher follows from the calls it keeps: #8737 answers it in
`planNativeSourceClosureRequirements`, and this change stands on it. Whether the realm's caller is installed follows
from the program having top-level code.

| module | change |
| --- | --- |
| `src/ir/dynamic/source-dynamic-contracts.ts` | `sharedBuiltinCaller` holds only where a startup source has a module-init unit; `functions` no longer depends on it |
| `src/ir/program/dynamic-function-methods.ts`, `dynamic-value-legalization.ts` | without the caller an argument list, whose elements it reads, is a named abort of the function |
| `src/ir/program/builtin-method-algorithms.ts` | so is `JSON.parse`, whose reviver it calls |
| `src/ir/program/regexp-function-replace.ts` | and a function replacement, whose arguments are such a list: `callsReplacers` answers it for both of its callers |
| `src/ir/program/native-realm-requirements.ts` | a constructor's `prototype` is held by the rule for prototypes, no longer also as one of its named methods: `{toString: String}` beside an `instanceof` threw out of the compiler |

Three places build an argument list (every use of `js.closure.argument-list`): `withArgumentList` (`apply`,
`Reflect.apply`, `Reflect.construct`, a proxy's), a function replacement (`regexp-function-replace.ts`), which
`String.prototype.replace` and (#8395) RegExp.prototype's own `Symbol.replace` function ask for, and
a call with a spread (`function-object-lowering.ts`). Each now aborts at its own site without the caller. An abort, not a
gap: a gap in a class member refuses the whole program. The vectors of `super(…)` (`derived-constructors.ts`) hold
operands already read and need no caller.

In a Script nothing can call such a function; an exported function of a module without top-level code stops at its abort.

Acceptance: each shape compiles, with and without a class; the same calls agree with node where top-level code runs
them; no second predicate for the dispatcher; programs with top-level code keep their bytes.

## Result (2026-12-23, on #8737's branch at `1285012a2d`)

| | #8737's branch | this branch |
| --- | --- | --- |
| 26 uncalled functions and classes without top-level code | 5 refused whole, 2 throw out of the compiler | 25 compile |
| the same 26 beside top-level code | 1 refused whole, 1 throws out of the compiler | 1 refused whole; the other 24 keep their bytes |

The one that stays refused has an unrelated gap (`class A extends B` in a script without top-level code; beside it, a
spread in `super(…)`, #8167). The throw was `{toString: String}` converted with `+` beside an `instanceof`.
That throw had the number #8747 reserved; it is fixed here, so #8747 has no file of its own.

`scripts/prepared-byte-identity.mts`: of 805 programs one differs from that branch, and it is main's own newer output (a
RegExp literal, #8640), which that branch does not hold yet. 23 programs around `prototype` of a constructor: 6 threw out
of the compiler, now one agrees with node and five abort by name (`"prototype" in String`); none is lost.

A built-in called directly through a variable in such a program is now answered (`const m = Math.max; m(k, 2)`), where
#8737 aborted.

Not changed: `this.b = Boolean(...a)` in a class is refused ("a dynamic value flows into any without a conversion"), with
top-level code too.
