---
id: 8108
title: "Prepared IR path: the constructors' @@species accessors (§23.1.2.5 …) and InstallErrorCause (§20.5.8.1)"
status: done
completed: 2026-12-17
assignee: ttraenkler/claude
created: 2026-12-17
updated: 2026-12-17
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8096, 8091, 8071, 7354]
loc-budget-allow:
  # 2026-12-17 (#8108): the species accessor joins each species constructor's row (`withSpecies`) and the seven getter
  # rows and their appended selectors are catalog rows themselves; the names and ids live in
  # src/shared/contracts/realm-species.ts. +27 lines over main dcec14cf.
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8108 — the constructors' `@@species` accessors and InstallErrorCause on the Prepared path

## Problem

Follow-ups of #8096. The realm catalog modelled only `@@hasInstance` and `@@toStringTag` symbol keys, so
`Promise[Symbol.species]` (and %Array%'s, %ArrayBuffer%'s, %Map%'s, %RegExp%'s, %Set%'s, %TypedArray%'s) was the
kernel's run-time abort `builtins:unmodelled:%Promise%` (an own miss of an identity-only constructor), or "a
Symbol.species key reaches an unmodelled builtin object". `new Error(m, { cause })`, a NativeError's and
AggregateError's `options` were the compile refusal "… with a second argument (options.cause)".

## Implementation Plan

Measured before coding: census `scripts/ir-census/prepared-census.mts --harness real --jobs 2 --timeout-s 240` on main
f8bd650f (2026-12-17) of `built-ins/*/Symbol.species/**` (29 files), `built-ins/Error/**`, `built-ins/NativeErrors/**`,
`built-ins/AggregateError/**` (212) and `built-ins/Promise/**` (729): see the Result table's Base column. Base buckets:
every Symbol.species file aborts (`unmodelled:%Array%` … 4 each, Promise 5); `options.cause` refuses in 4 files.

- **Contract** (`src/shared/contracts/realm-species.ts`, new, beside `keyed-collections.ts`): the seven species
  constructors and `speciesGetterId(name)` (`%get Promise[@@species]%`).
- **Catalog** (`native-realm-catalog.ts`): `Symbol.species` joins the catalog's symbol keys; `withSpecies` appends the
  getter-only accessor (configurable, not enumerable) to each species constructor's row, and one `get [Symbol.species]`
  row per constructor (length 0, native, held with itself) follows the catalog's last family. An identity-only row's
  symbol-keyed properties are modelled (`modelled`): the species accessor is the only one. The getter ids are
  **appended** to `NATIVE_INTRINSIC_SELECTORS`, so no earlier selector moves; the alias path names any symbol key.
- **Requirements** (`native-realm-requirements.ts`): `heldSpeciesGetters` holds the getter of each held constructor
  where the program reads `@@species` (a `js.object.well-known-symbol` use of the species id): no other key reaches it,
  so an ES5 program's realm is unchanged. `seedsAccessors` is the one predicate of whether a row's accessors are
  seeded (a family member's, now also a family constructor's; %Function.prototype%'s restricted pair only where
  reachable), which the kernel seeding (`native-realm.ts`) and `unheldKeysOf` share instead of two inline copies.
- **Backend** (`native-realm-families.ts`, `resources/native-realm-species.ts`, new, in `native-realm-symbols.ts`'
  shape): the kernel seeds `@@species` (`SEEDED_SYMBOLS` beside `@@toStringTag`); one function
  `__realm_species(this) -> this` is the supplied algorithm of every held species getter.
- **Kernel** (`source-object-bodies.ts`, `key-path-unresolved`): on an identity-only object an own key resolves (it is
  a real property: the seeded `@@species`); only a miss there stays unknown.
- **Fast paths honour a redefinition.** A program can redefine a species getter only where it holds Symbols:
  - Promise's SpeciesConstructor (`dynamic-promise-capability.ts`) skips the read for %Promise% only where Symbols are
    not admitted; otherwise it reads %Promise%[@@species] (the getter answers %Promise%).
  - ArraySpeciesCreate (`dynamic-array-species.ts`) and TypedArraySpeciesCreate (`dynamic-typed-array-species.ts`,
    #8098) keep their realm-constructor shortcut, guarded by one shared check `requireOwnSpecies`
    (`dynamic-symbol.ts`) where Symbols are admitted: `C[@@species]` must still be `C`, otherwise the named abort "a
    redefined @@species of a realm constructor". A species redefined to a value the realm would answer (e.g.
    `undefined` for %Array%) also aborts: precise, not wrong; a precise answer is a later slice.
  - RegExp's @@split SpeciesConstructor stays unread: a program that names `Symbol` refuses `split` already.
- **InstallErrorCause** (`dynamic-error-constructors.ts`): `installErrorCause` beside `errorWithMessage`: where
  `options` is an object and HasProperty(options, "cause"), Get and CreateNonEnumerableDataPropertyOrThrow, after the
  message and (AggregateError) before IterableToList. It reuses the `in` operator's proxy-aware `hasProperty`
  (`dynamic-object-statics.ts`, which takes the key's name where the legalization built the key) and Reflect.get's
  [[Get]] (`computedMemberAccess`), so a Proxy `options` runs its `has` and `get` traps, and the one non-enumerable
  define `defineHidden`, which AggregateError's `errors` (`defineErrors`) now shares.

Not in this slice (refused or aborted by name, never answered wrongly):

- A modelled own key of an identity-only constructor that the program **deleted** is still an unknown own miss (the
  kernel's `builtins:unmodelled:%X%` abort): `verifyConfigurable(Promise, Symbol.species)` and `verifyProperty`'s
  `isConfigurable` on %Promise%'s statics (16 Promise files) need the kernel to prove a deleted modelled key's miss.
  Next slice.
- A species getter called through a value (`desc.get.call(x)`, the `return-value.js` files): the built-in caller has
  no rung for it ("call through a value of a built-in the realm cannot call").
- An %Array% or %TypedArray% species redefined to `undefined` aborted by name (see above) instead of answering. Both answer
  by now: %TypedArray% already did on main 6fa09e99ad (`slice`, `subarray`, and `map` with `null`, measured 2026-12-23),
  %Array% does since #8699.

Acceptance:

- Correctness: `tests/issue-8108-prepared-species-getters-error-cause.test.ts` agrees with node on each species
  accessor's descriptor, getter name, length and value, Promise's SpeciesConstructor and ArraySpeciesCreate reading a
  redefined species (and the named abort for one the realm does not construct), and InstallErrorCause (own, inherited,
  absent, `undefined`, non-object options, order after the message, a throwing getter, a Proxy's traps), Promise's
  SpeciesConstructor with a throwing, `undefined` or non-constructor species, and a redefined %TypedArray% species
  getter. #8096, #8091, #8071 and
  `tests/issue-3518-native-realm-requirements.test.ts` (the new rows) pass.
- No ES5 pass lost (1,200-file sample `/home/user/lanes/s5.txt` against `/home/user/lanes/s5-main.fixed.jsonl`); four ES5
  programs (Error family, NativeErrors loop, arguments, strict callee) compile byte-identical to main.
- Code quality: one contract module for the species names; the accessor is added once (`withSpecies`), not per family
  row builder; one backend function serves every getter; one seeding predicate (`seedsAccessors`) replaces two copies;
  `defineHidden` serves `errors` and `cause`; no positional selector moves.

## Result

Census `prepared-census.mts --harness real --jobs 1` (2026-12-17), `built-ins/Error/**` and
`built-ins/*/Symbol.species/**` (122 files). Base: main dcec14cf. Branch: this PR's head (main dcec14cf merged, the
review fixes applied).

| Directory | Base pass | Branch pass | Files |
| --- | ---: | ---: | ---: |
| `built-ins/*/Symbol.species` (7 dirs) | 0 | 15 | 29 |
| `built-ins/Error` | 36 | 38 | 93 |
| **Total** | 36 | 53 | 122 |

An earlier run of the same branch (before the review fixes, base f8bd650f) also measured `built-ins/NativeErrors`
79 → 80 of 94 and `built-ins/AggregateError` 15 → 15 of 25.

- 0 pass → not-pass.
- ES5 guard (`/home/user/lanes/s5.txt`, 1,200 files, against `s5-main.fixed.jsonl`): 978 → 989 pass, 0 real losses.
  Two eval-code files timed out under load; both pass when re-run alone. After the review fixes the first 300 files
  were re-run: 240 → 242, 0 lost; and the 27 ES5 files that call an Error constructor with two arguments: 16 → 18
  of 27 against main dcec14cf, 0 lost.
- Byte-identical to main dcec14cf (sha256 of the Prepared binary): the four ES5 probe programs (Error family,
  NativeErrors loop, arguments, strict callee), re-checked after the review fixes, and 23 further ES5 programs the
  adversarial reviewer compiled.
- `cause_abrupt.js` passes since the review fix: InstallErrorCause's HasProperty and Get now run a Proxy's `has` and
  `get` traps (before, a Proxy `options` reached the realm's `js.object.has`, which traps uncatchably on a proxy).
- Still failing, each as a named abort or a refusal:
  - `symbol-species.js` ×6 and Promise `prop-desc.js`: the deleted-modelled-key own miss.
  - `return-value.js` ×6: the getter called through a value.
  - TypedArray `result.js`.
  - `cause_property*.js`: a shorthand property refusal, and SuppressedError is not in scope.
