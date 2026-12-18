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
  # 2026-12-18 (#8136): `intlRows` builds %Intl% and the three services with the catalog's private row builders
  # (`plainObjectRows`, `familyRows`), which are not exported; `familyRows` / `familyConstructor` take the service's
  # initial name (`Collator`), which differs from its path (`Intl.Collator`). The service table itself lives in
  # `src/shared/contracts/intl-services.ts`.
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
  `supportedLocalesOf`, `resolvedOptions`, the getter). `familyRows` / `familyConstructor` gain the initial name
  (`Collator` under the path `Intl.Collator`). Every row is held with %Intl%; every callable is `unavailable` (its call
  is the realm's named abort). Ids are appended to `originalValueIntrinsics` (positional: no selector moves).
- `builtin-prototype-keys.ts`: `Intl` joins `REALM_OBJECT_ROWS` (family `intl`, read as the realm object where held);
  every Intl row is a gated intrinsic, so `format` / `compare` / `resolvedOptions` stay certain misses in a program
  that does not name `Intl` (the "unguarded realm row" pitfall: `"format" in {}` aborted before the gate).
- `native-realm-requirements.ts`: the plain-object family arm holds the services' getters with %Intl%.

Reuse: `plainObjectRows`, `familyRows`, `familyConstructor`, `REALM_OBJECT_ROWS`, `GATED_INTRINSICS`. No duplicate
row builder.

Acceptance:

- Correctness: `tests/issue-8136-prepared-intl-namespace.test.ts` agrees with node on the identities, `name`,
  `length`, IsConstructor and descriptors of the namespace's members; a program without `Intl` misses `format` /
  `compare` for certain; `new Intl.Collator()` is the realm's named run-time abort.
- No ES5 or ES2015 guard pass lost.
- Code quality: one service table; the rows come from the existing builders; no per-service copy.

## Result

Landed as planned. Census `scripts/ir-census/prepared-census.mts --harness real`, 2026-12-18, base main da995e6f, box
at load 15-19 (other lanes' runs). Rows that failed with "child exited" or a timeout under load were re-run alone
(`--jobs 1`): all 44 pass.

| Set | Base pass | Branch pass | pass→not-pass |
| --- | --- | --- | --- |
| `intl402/**` ES5 files, 145 | 5 | 26 | 0 |
| ES5 guard, 1,500 files (`es5-guard1500.txt`, base `main.jsonl`) | 1,257 | 1,262 | 0 |
| ES2015 guard, 600 files (`es2015-guard600.txt`, base `es2015-base600.jsonl`) | 327 | 330 | 0 |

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
