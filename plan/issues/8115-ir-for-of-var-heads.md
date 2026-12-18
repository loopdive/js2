---
id: 8115
title: "Prepared IR path: for-of with var heads, names and binding patterns"
status: done
assignee: ttraenkler/claude
created: 2026-12-17
updated: 2026-12-17
completed: 2026-12-17
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8113, 8109, 7953, 7377, 7354]
depends_on: [8113]
loc-budget-allow:
  - src/ir/from-ast.ts
  # 2026-12-17 (#8115): +9 lines. `varLeafBinder` is the sibling of `localLeafBinder` / `moduleLeafBinder` (private
  # to from-ast), and the typed for-of arms' `var`-head refusal sits where those arms dispatch.
  - src/ir/select.ts
  # 2026-12-17 (#8115): +3 lines, formatting only: `carrierLeafReads` now names the ordinary selector's script-var model.
---

# #8115 — for-of `var` heads on the Prepared path

## Problem

#8113 left a `for (var … of v)` head refused on the Prepared path: at script level as `module-init unit contains a
nested var declaration` (the script-var model, `ScriptVarModel` in `src/shared/var-declaration-lists.ts`, modelled
only a for-in head), in a function as `for-of over a dynamic value with a var head` (`function-hoisting.ts` kept a
for-of head's name out of the function's hoisted vars, so the loop would have bound a slot of its own and code after
the loop, or a closure, would read a stale binding).

## Implementation Plan

Measured on main 7dee6b000 (2026-12-17), census `prepared-census.mts --harness real --jobs 2` over the 230
ES2015-edition files that spell a `for (var … of …)` head (207 in `language/statements/for-of/`, 8 in
`built-ins/Promise/*` and `staging/`) plus the 14 `language/statements/for-in/` files with a `var` head: **2 pass**.
Refusals: `nested var declaration` 140, `for-of over a dynamic value with a var head` 34 (run-time abort), the rest
other mechanisms (generators, closures without a return type, iterators the realm does not run).

A `var` head is a PutValue to the one hoisted binding (§14.7.5.7 step 6.h-i: `lhsKind` varBinding; a pattern is
BindingInitialization with an undefined environment, i.e. a PutValue per leaf). So it reuses #8113's assignment-target
mechanism instead of a parallel path:

- **Script level** (`var-declaration-lists.ts`): the Prepared model, renamed `"with-for-in-of-heads"`, also models
  any script-level for-of `var` head, a pattern's leaves too. Every consumer asks `isModuleInitVarList` /
  `moduleInitBindings`, so the head's names become `__mod_<name>` globals with no consumer change; the one that assumed
  a modelled head is an identifier (`moduleInitLeafNames` in `module-init-vars.ts`, read by `carrierLeafReads`) now
  takes the model.
- **Function level** (`function-hoisting.ts`): a for-of `var` head joins the hoisted names like a for-in head; a
  pattern head contributes its leaves (`bodyVarNames`). The function entry binds them (slot, or cell when a closure
  names them), a `var` sharing a parameter's name keeps the parameter.
- **Lowering** (`from-ast.ts`): `forOfHeadStore`'s `var` arm writes the name through `assignmentTargetReference`, a
  pattern through `lowerDynamicPattern` with `varLeafBinder`, the sibling of `localLeafBinder` / `moduleLeafBinder`
  that stores each leaf through its name's `assignmentTargetReference`. The typed for-of arms (vec, string, iter-host) bind a slot of the loop's
  own, so a `var` head refuses there by name (`for-of over <type> with a var head`); the ordinary selector never claims
  a `var` head, so JS-host output is unchanged.
- **Writes**: `isAssignedByPatternOrForOfHead` (`destructuring-pattern-shape.ts`) counts a name a for-of `var` head
  declares, so the mutation pre-pass gives it a slot, `planI32Slots` never promotes it to an i32 slot and the
  provenance counts its stores as the dynamic value.

Acceptance:

- Correctness: `tests/issue-8115-ir-for-of-var-heads.test.ts` agrees with Node: names and patterns at script level
  and in functions, the value after the loop, closures sharing the one binding, a head over a parameter, an outer
  name and a former i32 loop counter, break/return/throw closing a program iterator; the typed-iterable refusal.
- No pass lost on the subset; 0 pass → not-pass on the 1,200-file ES5 sample.
- Code quality: no second head-store path; the var pattern walk is the existing `lowerDynamicPattern` with another
  leaf binder; "a `for (var … of)` head" is one predicate (`isForOfVarHeadList`, `var-declaration-lists.ts`) that the
  script-var model, the write pre-pass and the function hoisting share.

## Result

Census `prepared-census.mts --harness real --jobs 2`, the 230-file subset above, base main 7dee6b000 vs this branch
(2026-12-17):

| subset | files (non-skip) | base | branch |
| --- | ---: | ---: | ---: |
| `language/statements/for-of/dstr/` (`var` heads) | 86 | 0 | 72 |
| other `language/statements/for-of/` | 108 | 0 | 47 |
| `language/statements/for-in/` | 8 | 2 | 2 |
| `built-ins/Promise/*`, `staging/` | 9 | 0 | 0 |
| **total** | **211** | **2** | **121** (+119, 0 lost) |

ES5 guard: the 1,200-file sample `/home/user/lanes/s5.txt`, this branch (`--jobs 2`; five `child exited` rows of the
loaded run rerun alone, all pass) against the base census of main 7dee6b000 (`/home/user/lanes/w8/s5-base.jsonl`):
983 → 989 pass, 0 pass → not-pass.

Tests: `tests/issue-8115-ir-for-of-var-heads.test.ts` (new, 4 cases); #7839's var-head refusal becomes an agreement
case, #7953 drops its var-head refusal; #7839, #7953, #8113 pass. The script-var model rows of
`tests/issue-7354-o5-for-in.test.ts` follow the model. That file was red on main 7dee6b000, unrelated to this change:
its own-key-walk fixture lacked `partialObjectShapes` (added, empty), and two refusal pins (`for (let k in o)`, a
Symbol-keyed `defineProperties`) compile on main 7dee6b000 too (probed): the let-head pin is dropped (covered by
`tests/issue-7964-lexical-for-in.test.ts`), the Symbol-keyed one becomes an agreement case; the file passes (27).

Still refused, by name: generators in the head or the iterable (`generator-plan producer`, 19; closures without a
return type, 21), iterators the realm does not run yet (`%Map.prototype%[Symbol.iterator]`, arguments objects,
strings), a `var` head over a typed iterable (a string literal), a for-in pattern head.

## Follow-ups (pre-existing, found in review, not fixed here)

- A function-level statement pattern `var [a] = [1]` read by a closure created before the statement traps unnamed
  (a run-time abort with no refusal label) on the Prepared path.
- A script `var` declared in a nested statement or a loop head and read through `this.x` / `globalThis.x` traps
  unnamed on the Prepared path.
