---
id: 8121
title: "Prepared IR path: every own key of %IteratorPrototype% and %GeneratorPrototype%, so walks over iterator objects are exact"
status: done
assignee: ttraenkler/claude
created: 2026-12-17
updated: 2026-12-17
completed: 2026-12-17
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8119, 8114, 8038]
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
  # 2026-12-17 (#8121): +57 lines (vs main b98475422). %IteratorPrototype%'s helper list and accessor table with their ids, the
  # unheld %GeneratorFunction.prototype% id, the two iterator prototypes as complete rows (helpers, accessors,
  # %GeneratorPrototype%'s `constructor` and @@toStringTag) in generatorRows, and the appended selectors. The rows
  # belong beside their family's rows; splitting the catalog's family rows into their own modules is #7976.
---

# #8121 — every own key of %IteratorPrototype% and %GeneratorPrototype% on the Prepared path

## Problem

Follow-up of #8119 (its "What remains" row of 14). On the standalone Prepared path (`TEST262_COMPILER_PATH=ir`) the
realm catalog models %IteratorPrototype% and %GeneratorPrototype% as identity-only objects (`identityOnly`): their
own keys are not all known, so the kernel aborts every walk that reaches one: a for-in over a generator object or an
array iterator (`verifyProperty`'s `isEnumerable`), a Symbol-keyed read that passes them (`it[Symbol.iterator]`), and
`"x" in it`.

## Measurement (base)

Family census, 235 files (`.tmp/fam.txt`): every ES2015 file under `built-ins/{GeneratorPrototype,GeneratorFunction,
ArrayIteratorPrototype,Map,Set,StringIteratorPrototype}`, `built-ins/Iterator/prototype/Symbol.iterator`, the ES2015
files elsewhere that spell `GeneratorPrototype`, `IteratorPrototype`, `ArrayIteratorProto` or
`Object.getPrototypeOf(g|gen|iter|function*`, and 60 sampled `language/{statements,expressions}/generators` files.
Base = PR #8221's head `847448375` (2026-12-17), `prepared-census.mts --harness real --jobs 2`:
48 pass, 58 fail, 123 compile_error, 6 skip. Run-time aborts this family owns:

| n | abort |
|---|---|
| 18 | `Object.getPrototypeOf(g)` of a generator function: %GeneratorFunction.prototype% is not held |
| 8 | `unmodelled:%IteratorPrototype%`: a walk reaches the identity-only %IteratorPrototype% |

## Implementation Plan

- **Catalog** (`native-realm-catalog.ts`, `generatorRows`): both prototypes become complete rows in `collectionRows`'
  shape (as %ArrayIteratorPrototype% in #8114): %IteratorPrototype% lists its ES2025 helpers (`members`, each
  `unavailable`), its `constructor` and @@toStringTag accessors (§27.1.4.1, §27.1.4.14) with a getter and setter row
  each (`unavailable`), and its @@iterator (#8119); %GeneratorPrototype% lists `next`/`return`/`throw`, its
  @@toStringTag `"Generator"` and its `constructor`, whose value %GeneratorFunction.prototype% no realm holds. The
  `identityOnly` wrapper goes away. The new function ids are appended to `NATIVE_INTRINSIC_SELECTORS`.
- **Held-ness** (`native-realm-requirements.ts`): the accessor functions join both iterator families' bases (so a read
  of `constructor` on an iterator calls the getter, which aborts (an unavailable callable), instead of reaching Object.prototype's); the
  helpers are pinned (`pinDataMethods`, as the collections' unmodelled methods) where a key of the program names one,
  so `typeof it.map` is `"function"` and a call aborts.
- **Certain misses** (`builtin-prototype-keys.ts`): %IteratorPrototype% and %GeneratorPrototype% move from
  `GATED_INTRINSICS` to `WHOLE_INTRINSICS`: every key of them a program can reach is held (%GeneratorPrototype%'s
  unheld `constructor` is Object.prototype's key too, never a certain miss), so `"drop" in o` keeps its base answer
  in every program and `"next" in o` becomes certain in a generator program.
- **Unheld keys**: `unheldSymbolKeyOwners` (`dynamic-symbol.ts`) drops %GeneratorPrototype% (its tag is now held) and
  adds %IteratorPrototype%'s @@toStringTag where it is held; `unlessUnheldOwnKey` (`own-property-guards.ts`) gains the
  %GeneratorPrototype% row beside Object.prototype's and Function.prototype's, with its unheld keys derived from the
  catalog (`GENERATOR_PROTOTYPE_UNHELD_KEYS`, as `FUNCTION_PROTOTYPE_UNHELD_KEYS`): `GP.hasOwnProperty("constructor")`
  aborts instead of answering `false`.
- **Object.prototype.toString** (`dynamic-object-tag.ts`): where the program holds %IteratorPrototype%, a value that is
  it or inherits from it (and from neither iterator prototype below it) reaches its @@toStringTag getter, which the
  realm does not hold: a named run-time abort, after the generator and array-iterator rows whose own tags shadow it.
- **%GeneratorFunction.prototype%** gets a catalog row (identity-only, `prototype` and @@toStringTag, held by no
  family), so %GeneratorPrototype%'s `constructor` refers to a row as every reference must.
- **Kernel** (`hinted-data-get.ts`): the hinted [[Get]] of a source closure falls back to the lookup for a generator
  function instead of reading Function.prototype's bag, so a generator function's inherited `constructor` aborts in
  the lookup (#8038's guard) and never answers Function. The fast path skipped that guard, which the identity-only
  rows had hidden.
- **Not in this slice**: holding %GeneratorFunction.prototype% (the 18 rows above). Its [[Prototype]] is
  Function.prototype, a built-in function entry, while an `$Object`'s `proto` field is typed `ref null $Object`, so
  the realm cannot allocate it as a family object; it needs its own design (next slice).
- **Acceptance.** Correctness: `tests/issue-8121-ir-iterator-prototype-keys.test.ts` (Node agreement for key queries,
  descriptors, for-in with keys the prototypes shadow, a `verifyProperty`-style walk, a certain miss of `drop` in an
  array-iterator program, and aborts for the unheld keys, by reason where the site has one); family census with no pass → not-pass; the ES5 guard
  with no pass → not-pass. Code quality: no new module; rows in their family's existing shape; the unheld-key guard
  is one more row of the existing table; no identity-only special case added.

## Result

Census (`prepared-census.mts --harness real`), base PR #8221's head `847448375` (`/home/user/wt-ipk-base`, `--jobs 2`)
vs this branch (`--jobs 1`), 2026-12-17:

| set | base pass | branch pass | pass → not-pass |
|---|---|---|---|
| family (235 files above, `.tmp/fam.txt`) | 48 | 50 | 0 |
| ES5 sample (`/home/user/lanes/s5.txt`, 1,200; base `/home/user/lanes/w9/s5-base.jsonl`, main `90d4304f6`) | 989 | 989 | 0 |

New passes: `built-ins/ArrayIteratorPrototype/next/property-descriptor.js` and
`built-ins/Iterator/prototype/Symbol.iterator/prop-desc.js` (both `verifyProperty` walks through %IteratorPrototype%).
The yield is small because the family's other rows stop elsewhere first:

| n | first blocker (branch) |
|---|---|
| 18 | `Object.getPrototypeOf(g)`: %GeneratorFunction.prototype% is not held (next slice, see the plan) |
| 6 | the test262 harness's `Iterator` binding preamble (`scripts/test262-iterator-binding.mjs`, added wherever a test names `Iterator`, e.g. `"Array Iterator"`) reads `%IteratorPrototype%.constructor`, %Iterator%, which the realm does not hold: now the getter's abort, before the identity-only abort |
| 20 | Map, Set and String iterator prototypes: their @@iterator owners and `next` are unmodelled |
| 26 + 34 + 24 | front-end refusals (generator-plan producer, module-init closures, closure parameters) |

Tests: `tests/issue-8121-ir-iterator-prototype-keys.test.ts` (Node agreement: key queries, a descriptor and
@@toStringTag through a generator object's chain; for-in over a generator object, an array iterator and
%GeneratorPrototype% with Object.prototype keys the prototypes shadow; a `verifyProperty`-style walk over
%ArrayIteratorPrototype%.next and deleting either prototype's `next`; a certain miss of `drop` in an array-iterator
program; Object.prototype.toString of a generator object, %GeneratorPrototype%, a generator's `prototype` and an array
iterator; aborts for %GeneratorPrototype%'s own `constructor` and any computed own key of it (the guard cannot tell a
held key known only at run time), the tag of %IteratorPrototype% and of an heir of it (both by reason), an iterator's
`constructor` and a helper's call). `tests/issue-8038-ir-generator-objects.test.ts` drops its pinned abort of
`typeof g().map`, now `"function"` as in Node; its abort of a generator function's `constructor` holds again through
the hinted-Get fix. `tests/issue-3518-*`, `8119-*` pass unchanged.


## Adversarial review

Fresh-context review: FIX-FIRST (1 major, 6 minor, 2 nits); all fixed or rebutted on the branch, see the PR body.
