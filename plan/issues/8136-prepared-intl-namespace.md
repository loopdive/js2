---
id: 8136
title: "Prepared IR path: %Intl% and its ES5 services (Collator, NumberFormat, DateTimeFormat) as realm rows (ECMA-402 §8, §10, §11, §15)"
status: done
completed: 2026-12-18
assignee: ttraenkler/intl
created: 2026-12-18
updated: 2026-12-18
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
language_feature: intl
goal: ir-full-coverage
sprint: current
related: [7354, 7979, 8040, 6717, 6986]
loc-budget-allow:
  # 2026-12-18 (#8136): `intlRows` (about 45 lines) builds %Intl% and the three services with the catalog's private
  # row builders (`plainObjectRows`, `familyRows`, `reference`, `callable`). Moving it to its own module needs those
  # builders exported to it, a value import cycle catalog <-> intl module (the import-cycle ratchet's `sccCountOver1`,
  # a second grant), or the builders moved out of the catalog first: a restructure of a module the other ES5 lanes
  # edit in parallel, filed as its own follow-up (see `## Review`, finding 6). The service table itself lives in
  # `src/shared/contracts/intl-services.ts`; the bound-name parameter the first version added to
  # `familyRows` / `familyConstructor` is gone (the constructor's name is its path's last part).
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8136 — %Intl% on the Prepared path

## Problem

On the Prepared whole-program path (`TEST262_COMPILER_PATH=ir`, standalone) the identifier `Intl` was not in scope:
every program naming it failed with `ir/from-ast: identifier "Intl" is not in scope`. The edition classifier counts 145
`intl402/**` files as ES5.

**No existing standalone Intl to reuse.** The lane brief assumed the legacy standalone path implements Intl. It does
not: legacy `--target standalone` refuses `Intl.Collator`, `Intl.NumberFormat` and `Intl.DateTimeFormat` at compile
time (#6986: "there is no ICU data in pure Wasm and no host Intl"; probe 2026-12-18). The only native pieces are the
`Intl.ListFormat` source prelude (#6839), the Temporal provider's lexical DateTimeFormat (#6442) and the compile-time
locale-canonicalization kernel (#6809), none of which serves these services.

Measured 2026-12-18 on main da995e6f (census `scripts/ir-census/prepared-census.mts --harness real --jobs 1`, the 145
files): 5 pass. Of the 140 others:

| Cause | Files |
| --- | --- |
| `Intl` not in scope, test without `testIntl.js` | 62 |
| `testIntl.js` harness: `Intl` not in scope (29) or the `%RegExp%` constructor unmodelled (28) | 57 |
| String/Number/Date locale methods called through a value (realm abort) | 7 |
| `toLocale{Upper,Lower}Case(locale)` refused at select | 7 |
| `Date.parse`, `class extends Intl.X` | 7 |

## Implementation Plan

Measured yield first: the realm rows alone (the namespace, each service's constructor, prototype and members as
function objects) unlock the object-model tests (`builtin.js`, `prop-desc.js`, `constructor/value.js`,
`supportedLocalesOf/builtin.js`, `resolvedOptions/builtin.js`, the getters' `builtin.js`): 21 files on a probe run.
Construction, options processing and formatting are the next mechanism (below), not this slice.

Target structure, each piece beside its siblings:

- `src/shared/contracts/intl-services.ts` (new, beside `reflect-methods.ts`): the one table of the services: name,
  prototype methods, the bound-function getter (`compare` / `format`), the constructor's `length`, requires and
  statics, and the ids (`%Intl%`, `%get Intl.Collator.prototype.compare%`). The catalog, the requirements and the gate
  read it; none repeats a name list.
- `native-realm-catalog.ts`: `intlRows`, in `promiseRows`' shape: %Intl% through `plainObjectRows` (its services as
  data properties, `@@toStringTag` "Intl"), each service through `familyRows` (constructor, tagged prototype,
  `supportedLocalesOf`, `resolvedOptions`, the getter). `familyConstructor` takes a constructor's initial name from
  its path's last part (`Collator` under `Intl.Collator`). Every row is held with %Intl%; every callable is
  `unavailable` (its call is the realm's named abort). The rows come last in `catalog()` and their ids last in
  `NATIVE_INTRINSIC_SELECTORS`, so no earlier row index or selector moves. Where ECMA-402 gives %Intl% or a prototype
  more keys than are modelled, the row is identity-only with the complete key list (`initialStringKeys`), as
  %RegExp.prototype%: a read of an unmodelled key aborts.
- `builtin-prototype-keys.ts`: `Intl` joins `REALM_OBJECT_ROWS` (family `intl`, read as the realm object where held);
  every Intl row is a gated intrinsic, so `format` / `compare` / `resolvedOptions` stay certain misses in a program
  that does not name `Intl` (the "unguarded realm row" pitfall: `"format" in {}` aborted before the gate).
- `native-realm-requirements.ts`: the plain-object family arm holds every row held with the object
  (`rowsHeldWith`, shared with the gate).
- `dynamic-object-tag.ts`: the service prototypes' own @@toStringTag beside the Promise prototype's;
  `dynamic-value-kinds.ts`: naming `Intl` brings the built-in caller, as naming `Reflect` does.

Reuse: `plainObjectRows`, `familyRows`, `familyConstructor`, `REALM_OBJECT_ROWS`, `GATED_INTRINSICS`. No duplicate
row builder.

Acceptance:

- Correctness: `tests/issue-8136-prepared-intl-namespace.test.ts` agrees with node on the identities, `name`,
  `length`, IsConstructor and descriptors of the namespace's members; a program without `Intl` misses `format` /
  `compare` for certain; `new Intl.Collator()` is the realm's named run-time abort.
- No ES5 or ES2015 guard pass lost.
- Code quality: one service table; the rows come from the existing builders; no per-service copy.

## Result

Census `scripts/ir-census/prepared-census.mts --harness real --jobs 1`, base main da995e6f. First version 2026-12-18
(commit 99e12cc7); re-measured after the review fixes 2026-12-18, box at load 15-19 (other lanes' runs). A row that
failed with a timeout under load was re-run alone and passes.

| Set | Base pass | Branch pass | pass→not-pass |
| --- | --- | --- | --- |
| `intl402/**` ES5 files, 145 | 5 | 26 | 0 |
| ES5 guard, 1,500 files (`es5-guard1500.txt`, base `main.jsonl`) | 1,257 | 1,262 | 0 (1 timeout, passes alone) |
| ES2015 guard, 600 files (`es2015-guard600.txt`, base `es2015-base600.jsonl`) | 327 | 342 | 0 |

The ES2015 gain is base-run timeouts under load (15 TypedArray and for-of rows), not this change: those files do not
name `Intl` and compile to the base's bytes (below).

**Byte identity of programs that do not name Intl** (review finding 1), 2026-12-18, base `/home/user/js2` at
da995e6f vs this branch:

- 443 test262 files (300 drawn from the ES5 guard, 150 from the ES2015 guard, the 7 naming `Intl` dropped), each
  assembled with its real harness (`prepared-toolchain.mts`' `realAssembly`) and compiled on the Prepared path:
  identical sha256 for all 388 that compile, the same refusal for the other 55. Before the
  `STANDALONE_GLOBAL_NAMES` fix 23 of the first 137 differed (the `Intl` literal's place).
- `scripts/prepared-byte-identity.mts` over all 805 proving programs: empty diff.

What still blocks the 119 `intl402` files that do not pass (branch buckets):

- **Service construction and algorithms (45):** `new Intl.X(locales, options)`, `resolvedOptions`, the `compare` /
  `format` getters, `supportedLocalesOf` and the String / Number / Date locale methods called through a value. Next
  mechanism: a branded service object (an Intl brand beside `REALM_BRAND`, its resolved options in the object's
  slots), constructed through `dyn.construct` of a held Intl constructor and through the built-in caller (a call
  without `new`), with one algorithm module per concern in `src/ir/program/` (`dynamic-intl-locales.ts`:
  CanonicalizeLocaleList and an `en-US`-only ResolveLocale; `dynamic-intl-services.ts`: construction, brand checks,
  resolvedOptions, the bound functions). Formatting reuses the locale-free native lowering that standalone already
  gives `localeCompare` and `toLocaleString`, so each service agrees with its String / Number / Date method.
- **`testIntl.js` harness (54):** the `%RegExp%` constructor is unmodelled on this path (`new RegExp(source)`); the
  RegExp lane's.
- **Select refusals (11):** `toLocale{Upper,Lower}Case(locale)` (locale-specific case mapping: tr/az/lt),
  `.localeCompare` / `.toLocaleString` method calls in slice 4.
- `Date.parse` (4), `JSON.stringify` (3), `class … extends Intl.X` (3), array spread (1).

The brief's premise that legacy standalone already implements Intl does not hold (see Problem), so no implementation
was reused beyond the catalog's row builders.

## Review

Adversarial review of 99e12cc7, 2026-12-18. Each finding and its resolution:

1. **Catalog rows shifted for programs that never name Intl (should-fix).** Fixed. `intlRows()` is the last group of
   `catalog()` and its ids the last `NATIVE_INTRINSIC_SELECTORS` (the first version also appended them to
   `originalValueIntrinsics`, which moved `MATH_OWN_PROPERTIES_SELECTOR` and every later selector). A second shift
   the reviewer's probes did not reach: `Intl` joining `REALM_GLOBAL_NAMES` moved its literal in the global object's
   enumeration (`STANDALONE_GLOBAL_NAMES`), changing 23 of the first 137 sample files (every program that enumerates
   the global object); `Intl` now keeps its provided place there. Proof in `## Result`. The test pins that the Intl
   rows and selectors come last.
2. **`Object.prototype.toString` of a service prototype (should-fix).** Fixed: `dynamic-object-tag.ts` tags the
   service prototypes beside the Promise prototype where the program holds `intl`. Tested against node.
3. **%Intl% and the formatter prototypes answered unmodelled keys as absent (should-fix).** Fixed in the
   `regexpRows` shape: %Intl% is identity-only over its services with the current ECMA-402 key list
   (`INTL_KEYS`) as `initialStringKeys`; NumberFormat's and DateTimeFormat's prototypes likewise with
   `formatToParts`, `formatRange`, `formatRangeToParts` (the table's `unmodelled`). A read of `PluralRules`,
   `getCanonicalLocales` or `formatToParts`, and `Object.getOwnPropertyNames(Intl)`, is now the run-time abort; a
   key outside ECMA-402 (`Intl.foo`) is still a certain miss. Not the Console pattern itself: with `identityOnly` alone
   a program holds the object only when it names a modelled member, which would refuse `Intl/builtin.js`-style files
   that name only `Intl`; `realmObject` now leaves `modelled` unset for a row whose initial keys are all known.
4. **A service called without `new` failed at compile time (should-fix).** Fixed as suggested: naming `Intl` brings
   the built-in caller (`callsBuiltinsThroughValues`), so `Intl.Collator()` is the caller's named run-time abort.
   Tested.
5. **Nits.** All fixed: the plain-object family arm holds `rowsHeldWith(id)` (shared with `GATED_INTRINSICS`, no
   name check); `intlBoundGetterId` takes the service; the method tuple is one shared type
   (`src/shared/contracts/realm-method.ts`), which `promise-members.ts` and the catalog now import instead of their
   copies; `familyRows` / `familyConstructor` lost the added parameter (initial name = the path's last part).
6. **LOC grant (process).** Rebutted, with a sharper grant reason. Moving `intlRows` to its own module needs the
   catalog's private builders exported to it, which makes a value import cycle (the import-cycle ratchet's
   `sccCountOver1`, a second grant instead of this one), or the builders (`data`, `reference`, `callable`,
   `members`, `familyPrototype`, `familyConstructor`, `familyRows`, `plainObjectRows`) moved out of the catalog first.
   That is the right cut, but it restructures a module the other ES5 lanes edit in parallel, so it is a follow-up of
   its own (to be filed by the lead; it would also take the existing families' rows out of the 1,900-line file). The
   catalog's growth is now +70 lines (`check-loc-budget`, base da995e6f).

Optional next mechanism (branded service objects, `en-US`-only ResolveLocale): not started in this PR; it is the
follow-up described in `## Result`.
