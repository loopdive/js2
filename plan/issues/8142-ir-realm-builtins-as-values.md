---
id: 8142
title: "Prepared IR path: Array.prototype.toString, the wrapper constructors and Object.prototype.toLocaleString as realm built-ins a value can reach"
status: done
assignee: ttraenkler/builtin-values
created: 2026-12-18
updated: 2026-12-18
completed: 2026-12-18
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
language_feature: builtins
goal: ir-full-coverage
sprint: current
related: [7557, 7574, 7746, 7579, 7350, 7978]
---

# #8142 — realm built-ins as values: Array.prototype.toString, wrapper constructors, Object.prototype.toLocaleString

## Problem

ES5 files on the Prepared IR path end at run-time aborts because a realm built-in is reached through a value (a
method read, a callback, a variable) or by a conversion, and the realm has no algorithm for it:

- `ToPrimitive of an array: Array.prototype's toString, which the realm lacks` — `String([1,2])`, `[1] + ""`,
  `[] == 0`: OrdinaryToPrimitive aborted on any array before reading its `toString`.
- `call through a value of a built-in the realm cannot call` (the built-in caller's abort): `a.toString()` on an
  array (Array.prototype.toString), `Array.prototype.map.call(a, String)` (assert.js `compareArray.format`), `var S =
  String; S(x)`, `o.toLocaleString()` (Object.prototype.toLocaleString).

## Measurement (base)

Family subset: 86 ES5 files (`.tmp/bv/fam.txt` in the lane worktree): every not-pass row of the lead's census
(`/home/user/js2/.tmp/es5/all.jsonl`) whose abort names one of the buckets above, Function.prototype's properties,
Object.prototype's own `toString`, `new` with a function `prototype`, or a direct call of `isFinite`/`parseInt`
(intl402 and eval rows excluded). Base = clean worktree of main `5c9da18e` (2026-12-18),
`prepared-census.mts --harness real --jobs 1`: **0 pass** (80 fail, 6 compile_error). Buckets: 39 call through a value
(11 of them Date `getYear`/`setYear`), 17 ToPrimitive of an array, 11 Function.prototype properties, 8 `new` with a
function `prototype`, 4 Object.prototype's own `toString`, 7 front-end refusals.

## Implementation Plan

Design: **each built-in is answered by the callee's identity with the realm's function object, through the existing
rung and conversion-method lists, so a method call, a call through a value (the built-in caller) and a conversion share
one algorithm.**

- **Array.prototype.toString** (`dynamic-array-join.ts`, `arrayToString`, beside join): ToObject(this), Get "join",
  the realm's join in place where the method is it (`joinElements`, now taking the length step only), any other
  callable through the dispatcher (`callbackCall`), else Object.prototype.toString's tag (`tagAnswer`). It is a
  **conversion method** (`conversionMethods`, `dynamic-builtin-methods.ts`) where the program holds arrays, so
  OrdinaryToPrimitive, the method-call rungs and the built-in caller all reach it. To let a conversion test loop, the
  conversion tests are written with the function's full builders (`BuiltinMethodBuilders = ObjectStaticBuilders`; the
  ToPrimitive builders receive them lazily, as the proxy builders already do). OrdinaryToPrimitive drops the array
  guard (`isArray`); the Date guard stays, with its own abort text.
- **Wrapper constructors through a value** (new `dynamic-held-constructors.ts`): `String`/`Number`/`Boolean` read as a
  non-inert value (`isInertIntrinsicUse`; `source-plain-objects.ts`, `wrapperUse`) join `methodValues` and the held
  wrappers. Their [[Call]] is a thisless rung (`heldConstructorRungs`, in `heldBuiltinRungs`) and their [[Construct]]
  an identity test before the ordinary `new` (`constructHeldThroughValue`, chained in front of #7978's TypedArray one);
  both reuse `dynamicRealmConstruction`, the family's own call/`new` writer. A call through the built-in caller passes
  no argument where its vector counts none (`passedArgument`). `heldNonConstructors` leaves them out
  (`BuiltinRung.constructible`).
- **Object.prototype.toLocaleString** (`builtin-method-algorithms.ts`, `objectToLocaleString`, beside the other
  Object.prototype algorithms): Invoke(this, "toString") — GetV through ToObject with `this` as receiver, then the
  conversion-method tests, else the dispatcher. One rung, held with the Object family (the realm already holds the row
  with `Object`, `NATIVE_OBJECT_PROTOTYPE_CONVERSIONS`).
- **Refused / left:** Function.prototype.toString and its properties, Date's component methods (`getYear`,
  `getFullYear`, …), `localeCompare`, `new` through a `.constructor` read, RegExp.prototype.toString, Math functions
  as values.
- **Acceptance.** Correctness: `tests/issue-8142-ir-builtin-values.test.ts` (Node agreement for each built-in at a
  method site, through a value and by conversion; a replaced `join`; non-callable `join`; ToObject's TypeError;
  wrapper call with/without argument and `new` through a variable); the updated #7746 and #7579 pins (arrays now
  convert, a Date still aborts); family subset with no pass → not-pass; the ES5 and ES2015 guards with no reproducible
  pass → not-pass; `prepared-byte-identity.mts` unchanged except programs that convert a value that may be an array.
  Code quality: one new module (the held constructors); every built-in reuses its sibling's helper (join loop,
  `dynamicRealmConstruction`, conversion-method chain, `arrayLikeObject`, `callbackCall`); no new catalog row.

## Result

Census (`prepared-census.mts --harness real --jobs 1`), base = clean worktree of main `5c9da18e`, 2026-12-18.

| set | base pass | branch pass | pass → not-pass |
|---|---|---|---|
| family subset (86 files above) | 0 | 30 | 0 |
| ES5 guard (`/home/user/js2/.tmp/es5/es5-guard1500.txt`, 1,500; base rows: lead's `main.jsonl`, main `da995e6f`) | 1,257 | 1,261 | 0 |
| ES2015 guard (`es2015-guard600.txt`, 600; base rows: `es2015-base600.jsonl`, main `da995e6f`) | 327 | 353 | 0 |

The guard bases are the lead's older runs (main `da995e6f`); with no pass → not-pass row none needed confirming on
`5c9da18e`, and their gains are not all this change's (the ES2015 ones are generator and TypedArray files main fixed
since).

`scripts/prepared-byte-identity.mts` (805 programs): one line differs, row 804 (#7746's fixture: a program that holds
arrays and converts a value that may be one — its ToPrimitive now tests Array.prototype.toString instead of aborting).

New passes: the 17 ToPrimitive-of-an-array files (`String(new Array(…))`, `substring` with array arguments, `+[]`,
…), `Array/prototype/toString/S15.4.4.2_A{1_T1,1_T2,1_T3,3_T1}`, `S13.2.1_A5_T1`, `RegExp/prototype/exec/15.10.6.2-9-e-1`,
`harness/compare-array-{different-elements,different-length,same-elements-different-order}` (String as a callback),
`Object/S15.2.1.1_A1_T{2,4,5}` and `Object/prototype/toLocaleString/S15.2.4.3_A{12,13}`.

Remaining in the family (56, by first abort): 23 calls through a value (Date `getYear`/`setYear`/`getFullYear` 12,
RegExp.prototype.toString through a String method on a RegExp `this` 3, a constructor read as `.constructor` and
called or constructed 4, `localeCompare` 2, Array.prototype.toLocaleString 1, `Math.sin` as a value 1), 11
Function.prototype properties (`toString`, `constructor`), 8 `new` with a function `prototype`, 5 Object.prototype's
own `toString` read, 1 ToString of a function's source text, 1 ToPrimitive of a Date, 7 front-end refusals
(`isFinite`/`parseInt` direct calls, `Function.prototype.call` provider).
