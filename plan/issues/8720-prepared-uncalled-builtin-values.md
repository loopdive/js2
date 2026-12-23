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
related: [7557, 8004, 8572, 8612]
---

# #8720 — An uncalled function refuses a program without top-level code

`function never(a) { return a.map(Math.abs); } var x = 1;` does not compile on the Prepared path:
`physical setup cannot be materialized (2 gaps): intrinsic callable js.closure.call:1 …`. The message names neither the
function nor the call. `Boolean(...a)`, `String?.(a)`, `Math.abs.call(null, a)` and `var f = String; f(a)` do the same.
Found by the review of #8572 (PR 8563).

## Cause

Unused top-level variables are blanked out of the source before the units are listed, so this program has no top-level
statement and no `<module-init>` unit. Module-init's prologue is what installs the realm's built-in caller (#7557), and
that caller's closure is what makes the plan reserve the dispatcher. `programDynamicContracts` still announced the
caller, so the function was written with calls of a dispatcher nobody reserves.

## Implementation Plan

| module | change |
| --- | --- |
| `src/ir/dynamic/source-dynamic-contracts.ts` | the caller exists only where a startup source has a module-init unit |
| `src/ir/program/dynamic-value-legalization.ts` | the existing refusal "in a program that creates no function value" also covers a spread call (`js.closure.apply-arguments`) |

The function's body is then the named abort, as for any other call it cannot make. In a Script nothing can call it; an
exported function of a module without top-level code stops at that abort instead of refusing the module.

Acceptance: each shape compiles; an abort is `never`'s own; the same calls agree with node where top-level code runs them.

## Result (2026-12-23, base main `583772d322`)

20 functions over `call`, `apply`, `map`, `new` and spread, each uncalled in a program without top-level code and called
in one that checks the answer:

| | main | this branch |
| --- | ---: | ---: |
| uncalled: program refused | 13 | 0 |
| called: same bytes as main | – | 20 |

`scripts/prepared-byte-identity.mts`: all 805 outcomes are main's (748 modules, 29 refusals, 28 errors).

Called, some of those functions stop at a named abort of their own, as on main (`Boolean(...a)`, `a.map(Math.abs)`).
