---
id: 7777
title: "Prepared path: one shared OrdinaryToPrimitive per program instead of a copy at every conversion site"
status: done
created: 2026-12-04
updated: 2026-12-04
completed: 2026-12-04
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7354
related: [7694, 7380, 7608]
loc-budget-allow:
  # 2026-12-04: +2 lines of wiring in the source producer, which alone holds
  # the planning identity (the entry's initializer) and the program's function
  # and derived-unit lists: one names the helpers' owner, one calls the lift.
  # The lift itself is `liftSourceToPrimitiveHelpers` in
  # src/ir/program-source-units.ts and src/ir/to-primitive-helpers.ts.
  - src/ir/program-source.ts
---

# One shared OrdinaryToPrimitive per program

## Problem (measured 2026-12-03/04)

The dynamic-value legalization expands OrdinaryToPrimitive (§7.1.1.1,
`src/ir/program/ordinary-to-primitive.ts`, called from `conversionBuilders` in
`dynamic-value-chains.ts`) **inline at every ToString / ToNumber / `+` site**.
Its size grows with what the program can hold. Each conversion method arm from
`conversionMethods` (`dynamic-builtin-methods.ts`) is repeated at every site:
Error.prototype.toString, the wrappers' `valueOf`/`toString`, and Object.prototype's own.

The test262 harness `propertyHelper.js` is included by 899 ES5 files. It now
compiles above the 30 s compile cap on the Prepared path.

Each row below is one local compile of `built-ins/Object/defineProperty/15.2.3.6-4-86.js`
+ `propertyHelper.js` (standalone, `prepared-program-required`, unoptimized), so times
carry about ±3 s of noise:

| build | compile | binary |
| --- | ---: | ---: |
| `31c2f92e5e` (before #7694 / PR #7741) | 32.7 s | 474,047 B |
| `88361d5541` (#7741 merged) | 47.7 s | 643,072 B |
| main `53b8df2169` | 40.0 s | 643,072 B |
| main `53b8df2169`, every OrdinaryToPrimitive replaced by its run-time abort (experiment, traps) | 16.2 s | 259,733 B |

- The #7694 step comes from reserving the Boolean and Number wrappers whenever an
  array method is read as a value. propertyHelper does that with
  `Function.prototype.call.bind(Array.prototype.join)`. The wrapper arm then joins
  every inline copy. For example, `isNegativeZero` grows from 926 to 1,594 WAT lines.
- The reservation is correct: a borrowed `join` can receive a primitive `this`.
  Narrowing it is therefore not a fix.
- The last row bounds what outlining can save at about 383 KB of 643 KB and about
  24 s. Outlining keeps one copy plus one call per site, so the real saving is lower.

## Implementation Plan

This is the plan as written before the code. Its emission point (a prologue lift
decided by a source predicate) did not hold; "As built" below says what replaced it.

**Target structure (follows the #7557 realm built-in caller, `src/ir/realm-builtin-caller.ts`).**

- **Shared helpers.** Module-init lifts one derived function per used
  `(receiver kind, hint)`: `(value) -> dynamic`.
  - It is created through `allocateLiftedFunctionArtifact` + `recordLiftedUnitProvenance`,
    exactly like `__realm_builtin_caller`. It therefore enters the Prepared inventory,
    the call graph and the #7380 sealing through paths they already cover. No new
    unit kind is needed.
  - Its body is one runtime-helper call, which the dynamic-value legalization expands
    **once** into today's `ordinaryToPrimitive`. The answer is the primitive as a
    carrier value.
- **Emission.** Emission is decided before legalization by a source-scan predicate in
  `source-dynamic-contracts.ts`, next to `realmBuiltinCaller`: does the program convert
  an object or function value? A helper that no site uses is one dead function, not a
  per-site cost.
- **Call sites.** Each conversion site in `conversionBuilders.toPrimitive`
  (`dynamic-value-chains.ts`) calls the helper. It then finishes with its own
  ToString / ToNumber / `+` step on the carrier result. Each site keeps only its own
  finish.
- **Module placement.** The lift goes in a sibling of `realm-builtin-caller.ts`. If
  the two lifts share their builder code, it is folded into one shared helper rather
  than copied.
- **Open in code.** How the site reaches the helper:
  - by a direct call to the lifted unit, which needs a call-graph record; or
  - through the realm, as the built-in caller is reached, which costs one dispatch.

  Decide by measurement.

**Reuse and duplication.**

- `ordinaryToPrimitive`, `callIfCallable` and `conversionMethods` stay the single
  source of the arms. No arm is copied or dropped.
- The `ToPrimitiveAnswer.text` / `.primitive` split narrows: the shared body needs
  only a carrier answer. Each caller's finish becomes the existing `primitive` arm.

**Open points to settle before code.**

1. **Abort sites.** `abortText` (`dynamic-value-chains.ts`) keys a site by function
   and reason (`abortBodies.site(fn, reason)`), not by instruction. Inside the shared
   function the reason text stays the same and the owning function becomes the
   helper. 10 tests assert these reason texts, among them `issue-1525`, `issue-7579`
   and `issue-3912`: they assert the text, not the owner. The helper needs a site
   owner that `abortBodies` accepts.
2. **Sealing.** This is answered by the #7557 precedent: a function lifted from
   module-init is already inventoried and sealed. Confirm with the #7380 owner on the
   PR.
3. **Hint `default`.** `+` uses hint `number`. Confirm that a single `number` function
   serves both ToNumber and `+`.

**Acceptance.**

- Correctness:
  - `15.2.3.6-4-86.js` + `propertyHelper.js` compiles under 30 s locally.
  - Its binary is no larger than the pre-#7741 474 KB.
  - The test still runs.
- No regression:
  - No test verdict changes on the ES5 propertyHelper cohort or the existing
    ToPrimitive tests (`tests/*to-primitive*`, `issue-7561-wrappers`, `issue-7671*`).
  - JS-host (`gc`) output stays byte-identical.
- Code quality:
  - The conversion sites shrink to a call plus their finish.
  - `ordinary-to-primitive.ts` keeps one concern.
  - No second copy of any arm.
  - No growth in `dynamic-value-chains.ts`.

**Expected yield (estimate, not measured).** Up to the 899 ES5 files that include
`propertyHelper.js`, wherever their only blocker is the compile cap. Before claiming
a number, measure it on a CI IR-path run.

## As built (2026-12-04)

The structure above was built first as written, and two of its points did not hold.
What was built differs in when the helpers are made. The rest is as planned.

**What changed, and why.**

- **A helper no site calls is not free.** The plan lifted the helpers in the
  module-init prologue, decided by a source predicate, and accepted an unused one as
  "one dead function". Its body holds the dispatcher call (`js.closure.call:0`), and a
  program with a closure that is not dispatchable cannot hold that call. Two existing
  tests then refused programs that compile on main, with
  `wasmgc:standalone physical setup cannot be materialized (1 gap): callable … is not dispatchable through a dynamic value`:
  `tests/issue-7354-o2-accessors.test.ts` ("a typed closure (not dispatchable) as a
  descriptor's getter") and `tests/issue-7354-fa-function-values.test.ts` ("refuses a
  closure in a callable contract…").
- **Lifting first renumbers the initializer's closures.** A site in another unit can
  only name a helper by a predicted place among the initializer's derived functions,
  so the helpers had to come first. That turned `<module-init>__closure_0` into
  `<module-init>__closure_5` (`tests/issue-7354-f0-dead-top-level-bindings.test.ts`).
- **So the helpers are lifted from the calls that exist.** A conversion site calls its
  variant's helper symbol. After every unit is lowered, `liftToPrimitiveHelpers`
  (`src/ir/to-primitive-helpers.ts`) lifts one function per symbol the program calls,
  legalizes it (which writes the algorithm, once), and retargets the calls to it. A
  helper's own algorithm may convert too, which lifts the helper it calls. The helpers
  take the ordinals after the initializer's own derived functions, so nothing is
  renumbered and a program that converts nothing gets no helper and no byte of change.
- The helpers are still derived functions of the entry's initializer, made with
  `allocateLiftedFunctionArtifact` and `recordLiftedUnitProvenance`. No unit kind was
  added.

**The open points.**

1. **Abort sites.** `AbortBodies.site` takes any function, so the helper owns its
   sites. Reason texts are unchanged; the owner of a ToPrimitive abort is now
   `__to_primitive_<receiver>_<hint>` instead of the converting function.
2. **Sealing.** The Prepared self-checks (`JS2WASM_VALIDATE_PREPARED=1`, which vitest
   sets) pass on every program compiled below. The confirmation with the #7380 owner
   on the PR is still to do.
3. **Hint `default`.** One `number` function serves ToNumber and `+` for an object.
   For a function it does not: the answer of a missing `toString` (the source text the
   closure does not carry) is NaN for ToNumber and the run-time abort for `+`. There
   are five variants: object × {string, number}, function × {string, number, default}.

**Direct call or realm.** A site calls the helper's unit directly. The realm route was
not built, so it was not measured: it needs a realm slot, an install function and a
call intrinsic in the backend, and adds one dispatch per conversion. The direct call
meets every acceptance number below.

**What still converts in place.**

- A program whose entry has no initializer (a script of declarations only): there is
  no unit to own a helper.
- A program that names `Symbol`: the algorithm refuses it by name, and in place the
  refusal stays the converting function's (which gets the abort body).

**Code.**

| file | role |
| --- | --- |
| `src/ir/program/to-primitive-variants.ts` (new) | the variants and their helper symbols |
| `src/ir/to-primitive-helpers.ts` (new) | the lift and the retargeting |
| `src/ir/lifted-helper-function.ts` (new) | the builder the lift shares with `realm-builtin-caller.ts` |
| `src/ir/program/retarget-calls.ts` (new) | call retargeting, shared with `number-to-string-target.ts` |
| `src/ir/program/ordinary-to-primitive.ts` | answers a carrier only; `ToPrimitiveAnswer` is gone |
| `src/ir/program/dynamic-value-chains.ts` | a site is a call plus its finish; 548 → 542 lines |
| `src/ir/program-source-units.ts` | `liftSourceToPrimitiveHelpers`, the producer's step |

## Result (2026-12-04)

Base is main `53b8df2169`; branch is `9c9204afe9`. All numbers are local runs in one
container (4 cores), on the Prepared standalone path, unoptimized.

**The two samples** (base and branch compiled alternately on an idle machine):

| program | base | branch |
| --- | --- | --- |
| `15.2.3.6-4-86.js` + `propertyHelper.js` | 54.4 s and 53.2 s, 643,072 B, runs | 21.0 s and 20.8 s, 279,409 B, runs |
| `15.2.3.6-4-348.js` (no include) | 4.4 s, 105,405 B, runs | 4.5 s, 88,340 B, runs |

The base compile was 46.1 s in one earlier run of the same session, so its time
varies by several seconds; the branch took 20.8 to 21.7 s in three runs.

**Verdict sample.** 80 `es5id` test262 files without `flags` or `negative`, spread
evenly over `built-ins/{Object,Array,String,Function,JSON}` and
`language/{expressions,statements,types}`: 40 that include `propertyHelper.js` and 40
that do not. Each was compiled with its includes and run once on base and on branch.

| sample | verdicts changed | verdicts (both sides) | bytes, base → branch | largest module |
| --- | ---: | --- | --- | --- |
| with `propertyHelper.js` | 0 of 40 | 29 run, 8 trap, 3 refuse | 23,730,099 → 10,329,420 | 651,878 → 285,595 |
| without | 0 of 40 | 29 run, 6 trap, 5 refuse | 4,027,018 → 3,160,914 | no file grew |

**Bytes.**

- `check:prepared-bytes` (804 proving programs, base against branch): 802 identical,
  2 changed, no outcome changed (750 compile, 53 refuse, 1 throws on both sides). The
  two are row 582 (`new Number(1) == v`, now a helper call) and row 445 (an entry
  without an initializer: the in-place algorithm now answers a carrier; +31 B in a
  compile of the same source).
- `scripts/prove-emit-identity.mjs` (gc, wasi and linear output, 60 file × target
  hashes): identical.
- A program that holds objects and functions and converts nothing: 27,025 B on both.
- One more statement of three conversions costs 1,124 B on the branch and 4,670 B on
  base (`tests/issue-7777-shared-to-primitive.test.ts` pins the former under 2,000).

**Tests.** 127 test files that compile through the Prepared path (every
`*to-primitive*`, `issue-7354-*`, `issue-7350-*`, `issue-7557`, `issue-7560-*`,
`issue-7561`, `issue-7574-*`, `issue-7609-*`, `issue-7671`, `prepared-array-*`, the
abort-text files and the new `issue-7777` file, among others): 3,213 of 3,242 tests pass. The 29
that fail were each run on base and fail there the same way. None is caused by this
change: `issue-1716` (5), `issue-3912-fast-number-stringify` (2), `issue-7194` (1),
`issue-7350-b3e-number-radix` (7), `issue-7354-l0c-annex-b` (1),
`issue-7354-m-refusals` (3), `issue-7354-o1-create-and-define-properties` (1),
`issue-7354-o4-member-read` (1), `issue-7354-str-strings` (1),
`issue-7354-u-abort-bodies` (2), `issue-7486-kind-abort-sites` (3),
`issue-7609-a1-kernel-seal` (1), `issue-7609-a1-sealed` (1).

**Not measured.** The yield on the 899 ES5 files that include `propertyHelper.js`
needs a CI IR-path run; the sample above only shows that no verdict moved in 40 of
them and that the slowest compile of the 40 took 25.8 s with other jobs running.
