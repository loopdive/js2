---
id: 7914
title: "Prepared path: the realm's built-in methods a dynamic call reaches (Array.prototype filter/map/…, String.prototype case/concat/search/match) as native callables"
status: in-progress
created: 2026-12-07
updated: 2026-12-07
priority: high
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
horizon: m
goal: ir-full-coverage
parent: 7354
assignee: ttraenkler/T-main-red
related: [7557, 7350, 7739, 7661]
# 2026-12-07: id reserved for ttraenkler/T-main-red by the lead (census bucket #4). Plan-only commit first; RV reviews.
---

# #7914 — built-in methods the realm's caller cannot call

## Problem (measured)

The Prepared-path census of 2026-12-07 ran on main `2f3b1b62` over the ES5 edition plus a 2,000-file sample of the rest
of the corpus. Its fourth-largest bucket is a run-time abort, "call through a value of a built-in the realm cannot call":
241 files, 153 of them ES5. In every one of the 241, that abort is the file's only compiled abort site. The census
method, totals, top buckets and the per-file callee list of this bucket are in
`plan/log/prepared-census-2026-12-07.md`.

The name is misleading. Most of these files are plain method calls on a dynamic receiver, `arr.filter(cb)`. The call's
[[Get]] reaches the realm's `%Array.prototype.filter%`. The method call has no rung named `filter`
(`heldBuiltinRungs`, `src/ir/program/dynamic-prototype-methods.ts`), so the dispatcher's built-in arm calls the realm's
built-in caller (`__realm_builtin_caller`, #7557: `src/ir/realm-builtin-caller.ts`, `src/ir/program/dynamic-builtin-call.ts`).
The caller's identity ladder has no rung for the method either, and ends in the abort.

**Which built-in, measured.** A probe was run on `2f3b1b62`. It was a local edit, never committed: it extended the
caller's fallback with one identity test per function id in `NATIVE_VALUE_INTRINSICS`, each aborting with its id. It
was run over the 241 files with `prepared-census.mts --harness real`. The probe and the file → callee list are in the
census log. Files per callee (ES5 in parentheses):

| callee | files (ES5) | | callee | files (ES5) |
|---|---|---|---|---|
| Array.prototype.filter | 56 (42) | | Object.prototype.toLocaleString | 7 (7) |
| String.prototype.search | 16 (15) | | Array.prototype.reduce | 7 (0) |
| Array.prototype.lastIndexOf | 15 (1) | | Array.prototype.some | 7 (0) |
| Array.prototype.map | 13 (5) | | Array.prototype.toString | 6 (6) |
| Array.prototype.concat | 12 (11) | | String.prototype.localeCompare | 5 (5) |
| String.prototype.match | 12 (12) | | Array.prototype.splice | 5 (0) |
| Array.prototype.reduceRight | 11 (0) | | Array.prototype.toLocaleString | 3 (2) |
| String.prototype.concat | 9 (9) | | Array.prototype.values / slice | 3 / 3 (0) |
| String.prototype.toLowerCase / toUpperCase | 8 / 8 (8 / 8) | | Array.prototype.sort / toSorted | 2 / 2 (1 / 0) |
| String.prototype.toLocaleLowerCase / toLocaleUpperCase | 8 / 8 (8 / 8) | | 10 others, 1 file each | 10 (1) |
| not a catalogued function id (callee unidentified) | 5 (4) | | | |

By prototype, per callee (the probe): Array.prototype 150 files (68 ES5), String.prototype 78 (73), Object.prototype 7
(7), Number.prototype 1. The census report's "Array.prototype 135, String.prototype 76" count test directories
(`built-ins/Array/prototype/…`), not callees: some files in other directories call these methods.

## Representation

The realm already gives each built-in one native callable value. The function object is the realm's
(`NATIVE_VALUE_INTRINSICS`). Its [[Call]] is the realm's built-in caller, one lifted function installed into the realm
(`js.closure.install-builtin-caller`), reached by every call through a value via the dispatcher's built-in arm. That is
the closure/function-value mechanism (`liftHelperFunction`, `emitClosureNew`, `emitCallablePack`); there is no per-site
mechanism to add. What is missing is the algorithms behind the caller's identity ladder.

Today a rung's algorithm is inlined at each method call that names it and again in the caller's body
(`dynamicPrototypeMethodCall`, `dynamicBuiltinCall`). With roughly 30 more algorithms that copying grows each named site.

**Decision proposed for RV:** each new built-in algorithm is a lifted function of the realm. Its body is the algorithm,
`(this, args) -> value`, made once per program by `liftHelperFunction`, as the caller itself is. A rung's `test` calls
that function where the callee is the built-in.

The seam is the one ToPrimitive already uses (`src/ir/to-primitive-helpers.ts`):
- one `liftHelperFunction` helper per name, owned by one unit;
- selected by a `LegalizationProgram` flag set where the owner exists (`sharedToPrimitive`, `source-dynamic-contracts.ts`);
- with its body written by the legalization (`toPrimitiveBody`, `dynamic-value-chains.ts`).

The built-in algorithms take the same flag-and-owner shape (`sharedBuiltinAlgorithms`, beside `sharedBuiltinCaller`). No
second mechanism is added, and slice 1's both-forms measurement compares like with like. The named site and the caller's ladder therefore share one body, and a
site holds one call instead of the algorithm. The Array family's six existing rungs (`pop`, `push`, `indexOf`, `join`,
`forEach`, `every`) move to the same shape in slice 1, so the family has one form.

The other families' existing rungs (String, Date, Object statics, Math, console) keep their inline form until their
slice. The follow-up is filed as its own issue when slice 1 lands, not left implicit.

If RV prefers the existing inline form, the alternative is to add the rungs inline as siblings. The gc output is
unaffected either way. The choice changes only the Prepared output size, which slice 1 measures for both forms on the
241 files before committing to one.

## Implementation Plan

Standalone only; no host import. Every algorithm is the spec's, over the realm's ordinary operations.

### Slice 1 — the Array callback family, copies and joins (138 files, 67 ES5)

- **`src/ir/program/dynamic-array-callback.ts`.** `arrayCallback(method)` already does forEach/every (§23.1.3.15, .6):
  snapshot the length, IsCallable, a live HasProperty per index.
  - Parameterise its per-index step by what the method accumulates: `filter` (CreateDataProperty into the
    ArraySpeciesCreate result), `map`, `some`.
  - `reduce`/`reduceRight` add the initial-value search (§23.1.3.24 steps 6–8) and run in either direction.
- **ArraySpeciesCreate (§10.4.2.3)** for `filter`, `map`, `concat`, `slice` and `splice`. No species logic exists in
  `src/ir/program` today; the one precedent is `dynamic-string-split.ts`'s `%RegExp%` SpeciesConstructor proof.
  - The rule: where `this` is not an Array, the realm `Array` (step 3).
  - Where `this` is an Array whose `constructor` [[Get]] answers `undefined` (step 6), the realm `Array`.
  - Where it answers the realm's `%Array%`, the realm `Array`, provided `%Array%[@@species]` is the realm's own getter,
    which answers `%Array%`. Slice 1 checks first that the realm row keeps that fixed, as `split` relies on for `%RegExp%`.
    If the row does not keep it fixed, `%Array%` joins this abort as well until it does.
  - Any other `constructor` is a named abort, "ArraySpeciesCreate with a constructor other than %Array%". That covers an
    Array subclass, a patched `constructor`, a non-constructor object, or an object whose `@@species` is read. It is
    never a silent realm Array.
  - The `constructor` [[Get]] itself runs (a getter's side effect is observable); only its answer is tested.
  - One shared `arraySpeciesCreate` helper in a new `dynamic-array-species.ts`, called by all five methods.
- **The loop gains a direction. This is new work, not reuse.** `indexLoop` and `indexSearch` (`dynamic-index-loop.ts`)
  both go through `countUp` only today. Slice 1 turns `countUp` into the one loop with a direction (up from start /
  down from start), shared by `indexLoop` and `indexSearch`. There is no `countDown` copy.
- **`lastIndexOf`** (§23.1.3.20) is `arrayIndexOf`'s search (`dynamic-array-index-of.ts`) run down.
  - Before `fromIndex`, both methods answer −1 when len = 0 (§23.1.3.20 / §23.1.3.16 step 3). `fromIndex` is then never
    converted, so its `valueOf` never runs. `arrayIndexOf` already has this arm (`wherePositive` around `startIndex`, `dynamic-array-index-of.ts`); `lastIndexOf`
    takes the same arm, and the test rows pin it for both.
  - After that, `fromIndex` is its own arm (steps 4–6):
    - absent → len − 1;
    - ToIntegerOrInfinity, with `-0` → 0;
    - `−∞` → answer −1 without searching;
    - ≥ 0 → min(n, len − 1);
    - < 0 → len + n, and −1 when that is < 0.
- **`concat`, `slice`, `splice`, `toString`, `toLocaleString`.**
  - `toString` is §23.1.3.36: `join` (`arrayJoin`) where `join` is callable, else `Object.prototype.toString`'s tag,
    which `dynamic-object-tag-call.ts` already answers.
  - `toLocaleString` is `join` over each element's `toLocaleString`.
  - `concat`/`slice`/`splice` are new rows in a new `dynamic-array-copy.ts`, sharing `lengthOfArrayLike`/`indexKey`
    (`dynamic-array-like.ts`).
- **Names.** `NATIVE_ARRAY_PROTOTYPE_ALGORITHMS` (`native-realm-catalog.ts`) gains the names. `ARRAY_ALGORITHMS` stays
  the one table.
- **Out of slice 1:** `values`, `sort`, `toSorted`, `toSpliced`, `with`, `copyWithin`, `reverse`, `shift`. That is 12
  files, 1 ES5; they are listed for slice 4.

### Slice 2 — String.prototype without RegExp, and Object.prototype.toLocaleString (55 files, 53 ES5)

Per row of `string-method-algorithms.ts`'s `METHODS` (which already does RequireObjectCoercible, ToString and argument
conversion), what each needs:

| method | kind | runtime body |
|---|---|---|
| `toUpperCase`, `toLocaleUpperCase` | `NativeStringMethod`, `native: "js.object.string-to-upper"` | new feature, case body below |
| `toLowerCase`, `toLocaleLowerCase` | `NativeStringMethod`, `native: "js.object.string-to-lower"` | new feature, case body below (with Final_Sigma) |
| `trimStart` | `NativeStringMethod`, `native: "js.object.string-trim-start"` | new feature; `buildStringTrimDefinition` (`src/runtime/wasmgc/values/string-trim-body.ts`) gains a side parameter, so trim and trimStart share one builder |
| `codePointAt` | `NativeStringMethod`, `native: "js.object.string-code-point-at"`, answer `code-point` (a Number, `undefined` past the end) | new feature and body (§22.1.3.4: CodePointAt over the UTF-16 array) |
| `concat` | `AlgorithmStringMethod` arm | none new: ToString of each argument left to right, folded with the existing `js.string.concat` |
| `localeCompare` | `AlgorithmStringMethod` arm | none new: ToString of `that`, then the existing `js.string.compare` (code-unit order; the realm has no Intl collation, which §22.1.3.12 permits) |

The locale forms are the plain forms: the realm has no locale data (§22.1.3.27, .28).

**Case mapping body.** Today the bodies of `__str_toUpperCase` / `__str_toLowerCase` are emitted by the legacy codegen
(`src/codegen/case-convert-native.ts`, `emitNativeCaseConversion`). The `_uni` variants carry the full Unicode mapping:
the simple and special case tables and Final_Sigma. The Prepared backend needs a body it can reserve from the runtime
layer.

**"Pure move", exactly:**
- **What moves.** Only two things go to `src/runtime/wasmgc/values/string-case-body.ts`, beside `string-trim-body.ts`:
  - the case table data (`UPPER_CASE_RUNS`, `LOWER_CASE_RUNS`, `UPPER_CASE_SPECIAL`, `LOWER_CASE_SPECIAL` and the
    Final_Sigma scan data);
  - a body builder that is a pure function of the type and function indices it is given, returning the function
    definition, as `buildStringTrimDefinition` does. It reads no `ctx` and registers nothing.
- **What stays in `case-convert-native.ts`, in the same order:**
  - every registration: the `ctx.funcMap.has("__str_toUpperCase_uni")` guard, the `ctx.mod.types.push` of the i32
    table array type and its `ctx.caseTableArrTypeIdx` memo, the function and table index allocation, and the
    `funcMap` / resolution-map entries;
  - it calls the builder where it emitted the body inline.
  So the module's type, function and global order is unchanged.
- **Direction.** The runtime module never imports `src/codegen/`; only codegen imports the runtime module.
- **Freeze.** This is the only legacy-codegen edit, stated here for the freeze.
- The new realm features build their bodies with that builder (`native-source-objects.ts`, like `js.object.string-trim`).
- The mapping is the `_uni` one the spec requires, not ASCII.
- Acceptance: gc byte identity IDENTICAL over the corpus, which proves the move. There is one case table in the
  repository, not two.
- **`Object.prototype.toLocaleString`** (7, ES5 7) is §20.1.3.5, `Invoke(this, "toString")`. It is one row of
  `conversionMethods` (`dynamic-builtin-methods.ts`) beside `toString`/`valueOf`, and lands here.

### Slice 3 — `search` and `match` (28 files, 27 ES5)

These go through the realm's RegExp VM (`regexpExec`, `dynamic-regexp-test.ts`, the same protocol `replace` uses). The
slice is coordinated with #7739, which owns `RegExp.prototype` in the realm; it starts after #7739 lands.

### Slice 4 — the remainder

The 12 Array files above plus `String.prototype.normalize`, `String.prototype.bold` and `Number.prototype.toLocaleString` (15 files, 2 ES5), as yield allows. The 5 unidentified callees get re-probed after slices 1–3.

### Compiler boundaries

The new modules get rows in `scripts/compiler-boundaries.json`, matching their siblings:
- `src/ir/program/dynamic-array-species.ts` and `src/ir/program/dynamic-array-copy.ts`: inventory rows
  `{ "state": "clean", "layer": "ir-program" }`, like `dynamic-array-like.ts`.
- `src/runtime/wasmgc/values/string-case-body.ts`: an entry in the `native-runtime` layer's `entries`, plus an inventory
  row `{ "state": "clean", "layer": "native-runtime" }`, like `string-trim-body.ts`.
- `src/codegen/case-convert-native.ts` keeps its row (`unmigrated`, `mixed-needs-split`). The move is the first step of
  its `nextBoundary` (separating generated native runtime) and leaves its state as it is.

### Reuse and removal

- Reused:
  - the ToPrimitive helper seam, for the lifted algorithms;
  - the one index loop, given a direction, under both `indexLoop` and `indexSearch`;
  - the one string-method table, the one trim builder and the one case table, moved rather than copied;
  - `js.string.concat` / `js.string.compare`;
  - the one conversion table;
  - the realm's caller, with its ABI unchanged.
- New: `dynamic-array-species.ts` (one helper) and `dynamic-array-copy.ts` (concat/slice/splice).
- Removed: the inline copies of the Array rungs at named sites, under the proposed form.

### Acceptance

- **Correctness.**
  - Each slice turns its probe-attributed files from the abort to pass or to a later, named gap. Every such gap is
    listed in the PR.
  - No pass → not-pass on the ES5 edition (`check:edition-ratchet`).
  - The census bucket shrinks by the slice's file count.
  - Every algorithm has node-agreement rows in `tests/issue-7914-*.test.ts`. They cover:
    - the observable order of getters, `ToPropertyKey` and callbacks;
    - an array-like `this`, a hole, and a length shrunk mid-iteration (`15.4.4.20-9-*`);
    - a non-callable callback's TypeError;
    - `lastIndexOf`'s `fromIndex` arms (absent, `-0`, negative, ≥ length, `−∞`);
    - for both `indexOf` and `lastIndexOf` on an empty array-like, −1 with a `fromIndex` whose `valueOf` throws or
      counts calls, which is never invoked.
  - Species rows for each of filter, map, concat, slice and splice:
    - a plain Array → realm Array;
    - an array-like `this` → realm Array;
    - an Array subclass instance and a patched `constructor` → the named abort, pinned as a refusal row, never a wrong
      answer;
    - a `constructor` getter's side effect observed once.
    The test262 `create-species-*` / `create-ctor-*` files of these five directories are listed with their verdict
    before and after the slice.
  - Slice 2: case rows outside ASCII, which need the `_uni` mapping (`'ß'.toUpperCase()`, `'İ'.toLowerCase()`, a
    Final_Sigma `'ΑΣ'.toLowerCase()`).
- **Bytes.** gc byte identity IDENTICAL (`byte-diff-corpus`). Prepared byte changes are confined to programs whose realm
  holds the Array (or String) family, with the size change reported (median, max). acorn self-parse `run: completed`.
- **Code quality.**
  - Each new algorithm is a row or a parameter of an existing table or loop:
    - forEach/every/filter/map/some/reduce* share one index loop;
    - indexOf/lastIndexOf share one search, over one direction-taking `countUp`, with no second loop;
    - the string rows share one table;
    - trim/trimStart share one builder;
    - there is one case table, moved, not copied.
  - The lifted algorithms use the ToPrimitive helper seam, not a new mechanism.
  - No new module over the LOC budget and no `func-budget-allow`.
  - The fresh-context adversarial review gets the diff and this plan, asks for proof of duplication or inconsistent
    shape, and its verdict is recorded in the PR body.

## Measured yield

- **Upper bound.** 241 files, 153 ES5: the bucket's single-blocker count from the census.
- **What it does not show.** The probe identifies the first built-in each file reaches, not what follows it. A file may
  reach a second unheld built-in, or a later gap, after its first is answered.
- **Per slice.** Each slice re-runs the census over the 241 files and reports pass / new first gap. That measured yield
  replaces the bound here.

## Slice 1 result

Branch `claude/7914-slice1-array-algorithms`, base main `2958a0989b` (the merged plan, with #7770's concat).

### What landed

- **Algorithms.** some, filter, map, reduce, reduceRight (`dynamic-array-callback.ts`, one iteration with a per-method
  step); lastIndexOf (`dynamic-array-index-of.ts`, indexOf's search run down); slice and splice (new
  `dynamic-array-copy.ts`); toString and toLocaleString (`dynamic-array-join.ts`, over join's loop). Names in
  `NATIVE_ARRAY_PROTOTYPE_ALGORITHMS`; one table, `ARRAY_ALGORITHMS`, now in new `dynamic-array-algorithms.ts`.
- **One loop with a direction.** `count` (was `countUp`, `dynamic-index-loop.ts`) counts up below an exclusive end or
  down to an inclusive one; `indexLoop` and `indexSearch` take the direction. No second loop.
- **ArraySpeciesCreate.** One `arraySpeciesCreate` (new `dynamic-array-species.ts`) for concat, filter, map, slice and
  splice. #7770 (merged to main while this slice was in progress) already had concat's species step inline; it is
  folded into the shared helper, and concat calls it.
  - **Semantics.** `constructor` undefined, an object, %Array% (by identity) or a source function (the realm's
    `has-source-closure-layout`) gives a realm Array. Any other function is a built-in the realm made, which may hold
    a @@species of its own (%RegExp%'s), and gets the named abort "ArraySpeciesCreate with a built-in constructor
    other than %Array%". A primitive is the TypeError. #7770's closed-realm proof covers the rest: in a program that
    never names `Symbol`, no source function or object holds a @@species, because functions keep fixed intrinsic chains
    and ordinary creation cannot link a function as [[Prototype]]. So a patched source-function `constructor` gives a
    realm Array, as in node, where the plan's abort-on-anything-else would have been needlessly coarse. A program that
    names `Symbol` gets no rung for the five methods (`ARRAY_SPECIES_ALGORITHMS`, which generalises #7770's
    concat-only exclusion), so its call reaches the caller's abort.
  - %Array%[@@species] is fixed: %Array% is identity-only, so any read or write of an unmodelled member aborts.
  - An Array subclass cannot be built today: `class S extends Array` is refused at its definition. A test pins that.
- **Representation: (a), lifted.**
  - Each algorithm is one function per program, `(this, args) -> value`, lifted through the ToPrimitive seam. The
    module is renamed `to-primitive-helpers.ts` → `shared-helpers.ts`, `liftToPrimitiveHelpers` →
    `liftSharedHelpers`, and the owner `toPrimitiveOwner` → `sharedHelperOwner`. One `sharedHelper` table maps both
    symbol families.
  - It is selected by `LegalizationProgram.sharedBuiltinAlgorithms` (`source-dynamic-contracts.ts`): the owner exists
    and the program has functions.
  - The legalization writes its body (`sharedArrayAlgorithmBody`).
  - The caller's rungs pass the caller's own vector. A named site packs its arguments with the new caller callable
    `js.closure.vector-of(a, b, c, count)`, chained with `js.closure.arguments` for more than three.
  - `vector-of`'s body is the dispatcher's existing argument-vector builder, `buildArgumentVector`
    (`src/runtime/wasmgc/values/builtin-caller-bodies.ts`), given a run-time length operand. It has no builder of its
    own.
  - The six older Array rungs take the same form. The shared `toString` calls the shared `join`.
- **Shared steps.**
  - New `dynamic-array-arguments.ts`: `whereArgument` (an argument's presence, as distinct from `undefined`: reduce's
    initial value, lastIndexOf's fromIndex, splice's counts) and `argumentsFrom` (the items of push, splice and
    concat; push and concat now use it).
  - `dynamic-array-like.ts`: `relativeIndex`; `indexElement`, one HasProperty + Get used by the callbacks,
    indexOf/lastIndexOf, slice, splice and concat; `createDataProperty`, also used by concat.
  - `dynamic-number-steps.ts`: `bySign`, `minusOne`.
  - `dynamic-value-types.ts`: `numberOf`, and `booleanOf` gains `f64.gt`/`f64.ge`.
  - `dynamic-realm-calls.ts`: `dispatchedCall`, Call through the dispatcher, else the named abort.
  - `ReceiverCall`: a BuiltinCall without its callee, which a shared function is not given.
- **Borrowed-receiver wrappers.** `toString`/`toLocaleString` share every object's conversion names, so reading one as
  a value no longer reserves the Boolean/Number wrappers (`source-plain-objects.ts`).

### Measured yield (2026-12-07)

Method: `prepared-census.mts --harness real --jobs 2` over the bucket's 241 files (paths from
`plan/log/prepared-census-2026-12-07.md`). The base is a `git archive` of main `2958a0989b`; the head is a snapshot of
the branch's working tree.

| | base pass | head pass | pass → not-pass |
|---|---|---|---|
| 241 bucket files | 11 (#7770's concat) | **129** | 0 |
| of them ES5 (153) | 10 | **61** | 0 |
| ES5 `built-ins/Array/**` (212 files, `es5-files.mts`) | 149 | **197** | 0 |
| `create-species-*` / `create-ctor-*` of the five methods (51 files) | 2 | **10** | 0 |

Per callee (files / head pass): filter 56/55, lastIndexOf 15/14, map 13/9, concat 12/11, reduceRight 11/10, reduce
7/7, some 7/7, toString 6/6, splice 5/5, slice 3/3, toLocaleString 3/2. The bucket's String, Object and remaining Array
callees (slices 2–4) are unchanged.

New first gaps among the slice's own callees (each one file, the rest pass):
- `harness/compare-array-*` (4 files, map): `assert.compareArray`'s message calls `Array.prototype.map.call(a, String)`.
  The callback `%String%` is a built-in called through a value, which the caller has no rung for (slice 2 / String
  as a value).
- `filter/15.4.4.20-6-8.js`: ToPrimitive of an array (`ARRAY_TO_PRIMITIVE`), which is ordinaryToPrimitive's Array arm,
  not this slice.
- `lastIndexOf/15.4.4.15-1-7.js`: lastIndexOf on a String, the named abort (the realm lacks a String's own index
  properties, as for indexOf).
- `reduceRight/15.4.4.22-1-8.js`: an index read on a String object (the same realm gap).
- `toLocaleString/primitive_this_value.js`: a primitive element's toLocaleString is Boolean.prototype's inherited
  Object.prototype.toLocaleString (slice 2), the named abort.
- `bind/S15.3.4.5_A5.js` (concat): `new` on a bound function, which is #7560's, not concat's.

The 51 species files: 8 move from the caller abort to pass (filter, map, slice, splice × `create-ctor-non-object`,
`create-ctor-poisoned`). Concat's two already passed and still do. The other 41 are refused at compile: `Symbol` is not
in scope (33), `parseInt` (5), `Proxy` (2), and one ordinary-descriptor plan.

### Bytes: lifted (a) vs inline (b)

Method: `.tmp/bytes.mts` compiled each of the 241 files with the real harness assembly through the Prepared entry
(`prepared-toolchain.mts`'s `realAssembly` and `options`). It ran on two copies of the same tree that differ only in
`sharedBuiltinAlgorithms` (true = (a), false = (b)), with all 17 Array algorithms in both. Base main `2958a0989b` plus
slice 1, 2026-12-07.

| | (a) lifted | (b) inline |
|---|---|---|
| median bytes | 103,919 | 103,677 |
| sum over 241 | 25,867,616 | 26,009,201 |

Per file, (a) − (b): median +172 B (+0.17 %), min −44,743, max +1,360. (a) is smaller on 44 files and larger on 197.

Why: most files reach one Array method at one site. There (a) pays the lifted function's frame, two vector reads and
the site's `vector-of` packing, and saves no second copy. Files with several sites, or harness callers that hold the
rung, save up to 44 KB. (a) was chosen (coordinator, then lead, 2026-12-07) for the total (−141.6 KB), for one body
per algorithm, and because slices 2–4 extend it. There is no hybrid.

### Adversarial review (fresh context, 2026-12-07)

Verdict on the first commit: CHANGES, 5 blocking findings and 12 nits. How each was handled:

| # | finding | handling |
|---|---|---|
| 1 | A built-in constructor with its own @@species (%RegExp%) silently gave a realm Array | Fixed. %Array% is tested by identity; a source function (`has-source-closure-layout`), an object or `undefined` gives a realm Array; any other function is the named abort. Row `constructor = RegExp` added. |
| 2 | `toString` bypassed join's String-object guard | Fixed. Its realm-join arm calls the guarded join (the shared one where shared). Rows added for a String object with and without a borrowed join. |
| 3 | HasProperty + Get written five times | Fixed. `indexElement` (`dynamic-array-like.ts`) is used in all five places. |
| 4 | Dispatch-or-abort written twice | Fixed. `dispatchedCall` (`dynamic-realm-calls.ts`) serves the callbacks, toString and toLocaleString. Not folded: the three older copies on main (`dynamic-regexp-test.ts`, `ordinary-to-primitive.ts`, `dynamic-function-operations.ts`), whose abort replaces the whole answer rather than the call, or which go through other builders (ToPrimitive's `builtinOnly`, [[Construct]]'s publish). Left as a follow-up for the lead to file. |
| 5 | IsArray computed two ways | Fixed. `isArrayObject` is removed; every site uses `arrayBrandOfKind`, as concat and `Array.isArray` do. |
| 6 | `setLengthOf` duplicates the "length" key | Fixed. slice and splice pass `lengthOfArrayLike`'s `read.key`; `setLengthOf` is removed. |
| 7 | `fromEnd` is `numberOf`; `len - 1` built three times | Fixed. `fromEnd` is removed; `minusOne` (`dynamic-number-steps.ts`) is used. |
| 8 | Own helpers not used | Fixed. Raw binaries in the touched array modules, the loop and `nonNegative` now use `booleanOf`/`numberOf`. |
| 9 | `vector-of` width 3, joins are quadratic | Justified in a "why" comment. It is one fixed-arity callable as wide as `splice(start, count, item)`; only rarer, wider sites pay the splices. new/push is not used because it is the dispatcher's private builder and needs a growable vector per site. |
| 10 | Seam module and owner keep old names | Fixed. `shared-helpers.ts`, `liftSharedHelpers`, `liftSourceSharedHelpers`, `sharedHelperOwner`; boundary row path updated. |
| 11 | `arrayAlgorithmOfHelper` casts unchecked | Fixed. It is checked against `ARRAY_ALGORITHMS`. |
| 12 | Shared `toString` inlines join's loop again | Fixed with #2. It calls `arrayRungAlgorithm(program, "join")`. |
| 13 | `whereArgument` guards an impossible case | Fixed. A vector always comes with its leading reads, which a comment now says. |
| 14 | Garbled or narrating comments | Fixed (`ReceiverCall`, `relativeIndex`, filter's index). |
| 15 | `callAt` curried over `get` | Fixed. It takes the `indexElement` record. |
| 16 | reduce's `seeded` is an f64 slot | Fixed. It is an i32 Boolean slot. |
| 17 | `"splice"` repeated | Fixed. A `SPLICE` constant. |

## WIP (paused 2026-12-07)

Paused by the owner's decision. Slice 1's code and the review fixes are complete, and the tree compiles.

- **Done.** All of slice 1 above, plus every review finding (table above). The one exception is #4's three older
  dispatch copies on main, which are left as a follow-up.
- **Gates run on the final code (after the review fixes):**
  - typecheck, lint, prettier: pass.
  - loc/func budgets (merge-base and `LOC_GATE_BASE=origin/main`), coercion-sites, oracle-ratchet, dead-exports,
    compiler-boundaries `--mode inventory`: pass.
  - Census, re-run on the final head: unchanged. 241 bucket files 11 → 129 (ES5 10 → 61); ES5 `built-ins/Array`
    149 → 197; species files 2 → 10; no pass → not-pass.
  - acorn `--self-parse`, script and `--form module`: 865 checks, run: completed.
  - `tests/issue-7914-array-algorithms.test.ts`: 16/16. prepared-array-{callback,concat,index-of,join,pop,push} and
    issue-7352: all pass.
- **Gates run on the first commit (5860e098ec), before the review fixes:**
  - gc byte identity (`byte-diff-corpus.mts`, sample corpus, INPUT_ROOT probe7): IDENTICAL, 2,226 binaries, 0 differ.
  - `prepared-byte-identity.mts`: 1 of 805 proving programs changed, #804, an array `.join`, 56,275 → 56,698 B.
  - Node 25 run of the new test file: 14/14.
- **Not run on the final code:**
  - gc byte-diff and prepared-byte-identity again. The review fixes touch only `src/ir/program` modules and IR
    renames, but this is not re-measured.
  - Node 25 again.
  - The rest of the related test list: issue-7557, 7560, 7561, 7579, 7580, 7777, 7354-fa, 7688, 7756, 7844,
    7350-b3e, 7709, 7693, 3934. A sequential run was still in progress at the pause.
- **Open:** a PR (the coordinator opens it, held), and filing the follow-up for the older dispatch copies.
