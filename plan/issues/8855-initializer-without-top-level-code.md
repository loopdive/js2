---
id: 8855
title: "Prepared path: a module of functions alone has no initializer to make its function values or the built-in caller"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: medium
task_type: bugfix
area: ir
language_feature: function-values
goal: ir-full-coverage
sprint: current
parent: 7557
related: [8347, 8720, 8820, 7354]
loc-budget-allow:
  - src/ir/prepared-program/program-source.ts
  - src/ir/identity.ts
---

# A module without top-level code still has work at startup

## Problem

`export function run() { return 'banana'.replace(/a/g, function () { return 'xy'; }).length; }` crashes the compiler:
"physical module construction failed: Cannot read properties of undefined (reading 'vector')". With `var q = [1]` in the
module it compiles.

The replacer's argument list is read through the realm's built-in caller, a closure that module-init installs. A source
without top-level code has no module-init. The same hole has three more forms, measured on main fb4884f5f5, 2026-12-23,
each in a module of functions alone:

| Program | main | this change |
|---|---|---|
| function replacement, `o.g(...a)`, `Reflect.apply`, `Reflect.construct` | compiler crash | right |
| `JSON.parse`, `new P()` with `P.prototype` | refused ("needs runtime function materialization") | right |
| `f.call`, `f.apply`, `f.bind`, `[…].map(String)` | run-time abort | right |
| a declaration read as a value (`x.replace(r, g)`, also imported) | refused, or an abort body ("g is not in scope") | right |
| `var x;` beside such a declaration | **wrong answer**: `g` is `null` | right |

In the last row module-init exists, but the plan calls it only for statements that evaluate something.

## Implementation Plan

- `src/ir/prepared-program/startup-prologues.ts` (new): which sources' initializers have a prologue, read from the
  contracts the lowering of that prologue already reads (`declarationValues`, `realmBuiltinCaller`).
- `buildIrUnitInventory` gives a source on the option `initializedWithoutCode` its module-init unit, the third fallback
  of the existing anchor.
- `prepareIrProgramSources` reads the facts with a unit in every source without code, then once more without those that
  have no prologue. So a program that needs none keeps its bytes. The second reading asks the per-source refusals
  (`preparedSelectRefusal`) only of the sources that lost their unit: nothing changed for the others. The repetition is
  the wrapper `prepareIrProgramSources` around one reading, `prepareInitializedSources`.
- `IrModuleInitPlan.prologue` makes `hasStartupWork` true, the one place that decides whether an initializer runs.
- Only where the policy has the native probe for `undefined`, as the compiler's own policy does: the caller's algorithms
  need it. With a hand-made policy without it a source without code keeps having no initializer, and the refusal "read as
  a value is in a module that runs no top-level code" stays for it. (Found with the merge: 190 unit tests build such a
  policy and failed before this condition.)

- With the caller, functions are values, so one that binds its own `this` must be called with a receiver, and a direct
  call installs none. That refused the program, also where nothing calls the function:
  `function k() { return this; }`, called by an unused export, beside an unused `s.map(Math.abs)`. Main compiled it with
  an abort body for `k`. Now `k` alone gets that abort body (`receiverlessFunctions`), in a program with top-level code
  too, where main refuses.

Acceptance: the table's rows answer as Node does; a program with none of them compiles to the same bytes; no program that runs on main is refused. Quality: one
module decides, and no consumer (`replace`, spread, `Reflect`) knows about the missing initializer.

## Result

- `scripts/prepared-byte-identity.mts`: 798 of 805 outcomes are main's; the other 7 were the removed refusal and now
  compile (2026-12-23, base fb4884f5f5; the same 798 and 7 after each merge, bases 4457040f2b, 029d99cb34 and f57f5084d7).
- Compile time of 800 numeric functions without top-level code, 5 runs in 2 processes each: median 6.3 s on main, 7.0 s
  here (the facts are read twice; the noise is of that order). A program whose sources all run code is not touched.
- Left: `runsTopLevelCode` of `programFacts` (#8820) decides nothing any more under the compiler's own policy,
  only under one without the `undefined` probe.
- Left: a class in a module without top-level code is refused by its TDZ (#7842), as it is with top-level code.

### With the realm libraries (#8373, PR 8725) and Node's modules (#8802, PR 8758)

Merged with main 4457040f2b, 2026-12-23.

- A library always runs code and runs first, so its initializer installs the built-in caller and a module of functions
  alone behind it needs none for that. It still gets one for its own function values. Three tests.
- Node's modules reach the compiler as one script that calls itself, which has top-level code: read once.
- Compile time, median of 3 runs in 2 processes: a library of 100 classes behind a module of one function 6.5 s
  (main 7.2 and 7.3 s, noise); 20 modules of 12 functions 7.1 and 7.6 s (main 6.7 and 7.0 s).

### PR 8663 (#8720), on hold

It has two parts, against a main without #8820:

- "No built-in caller where nothing runs top-level code" is on main since #8820.
- A spread call without any function value (`never(a) { return Boolean(...a); }`) becomes the function's named abort
  instead of refusing the program. Here such a program has the caller and the call is compiled. Its test file passes
  on this branch (7 tests), and none of its functions has an abort body any more.

What it does and this change does not: an uncalled function costs next to nothing under its rule, while here it brings
the built-ins it could call. Measured on main 029d99cb34 and on this branch merged with it, 2026-12-23:

| Program | main | this change |
|---|---|---|
| `function never(a) { return a.map(Math.abs); }` | 45 bytes, abort body | 43,632 bytes |
| the same beside `export function run() { return 2; }` | 77 bytes, abort body | 44,078 bytes |
| `function never(a) { return Boolean(...a); }` | refused | 77,400 bytes |
| a `never` that reads the declaration `g` as a value, beside `run` | refused | 85,036 bytes |

No condition keeps main's size here, on purpose. The facts are read for the whole program, not per function, so "only
functions nothing reaches need the initializer" takes a reachability walk before them. And leaving out the initializer
does not leave out the function: it is still lowered, which gives an abort body in the first two rows and refuses the
program in the last two. The remedy is to drop unreachable declarations before the facts are read, for every
program, with or without top-level code. That is a change of its own.
