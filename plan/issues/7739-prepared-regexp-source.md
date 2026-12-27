---
id: 7739
title: "Prepared path: RegExp.prototype source, flag getters and flags as native accessors of the realm (acorn lineBreakG)"
status: done
completed: 2026-12-25
created: 2026-12-03
updated: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7684
depends_on: [7699]
related: [7684, 7699, 7715, 7689]
# 2026-12-03: id reserved for ttraenkler/L7699o by the lead; split out of #7699 (lead decision 06:32Z).
---

# #7739 — `RegExp.prototype.source` on the Prepared path

Stacked on #7699 (branch `claude/inspiring-gates-0vbz2g-7699`, head `9a8a6956`).

## Problem (measured)

2026-12-03, base `891c7241` (#7715 + #7698), strict Prepared entry, standalone. `var lb = /a/; var s = lb.source;`
compiles and traps `unreachable` at run time in `builtins:findOwn` ← `builtins:lookup` ← `builtins:get` ←
`js.object.get`; no abort site is recorded. `lb.lastIndex` (own data property) returns. acorn L243
`var lineBreakG = new RegExp(lineBreak.source, "g")` is on M1's path.

Cause (read from the code, `file:line` on the base):
- %RegExp.prototype% is identity-only; its modelled keys are `constructor`, `exec`, `test`
  (`native-realm-catalog.ts` `regexpRows`), so the seed marks it `BUILTIN_IDENTITY_ONLY_FLAG`
  (`realm-family-bodies.ts` ~176) and `findOwn` on a miss runs `abortUnknownOwnMiss`, a bare `unreachable`
  (`builtin-function-property-bodies.ts` ~105–146).
- The legalization sends every object-receiver key but `__proto__` to `js.object.get`
  (`dynamic-member-access.ts` ~307, ~325), so nothing refuses first.
- The kernel already calls built-in getters on [[Get]] (`buildAccessorCall` → `callVector` → `entry.algorithm`,
  `builtin-function-property-bodies.ts` ~203–250), but an entry's algorithm is fixed per behaviour, and `native`
  compiles to `unreachable` (`builtin-function-bodies.ts` ~351–362). The catalog's `accessor()` requires a setter.
- A run-time constructed RegExp (#7699) stores the RAW pattern in matcher field 4 (driver), a literal stores
  EscapeRegExpPattern's text (`literal-table.ts` ~36).

## Implementation Plan

1. **Catalog** (`src/runtime/contracts/native-realm-catalog.ts`): `accessor(name, get, set?)` with an optional
   setter (absent → `undefined`); %RegExp.prototype% gains `accessor("source", "%get RegExp.prototype.source%")`
   and the getter's `callable` row (`native`, length 0, name `get source`); `source` joins the prototype's
   modelled keys. Downstream, an absent setter is `undefined` in `realm-family-bodies.ts` `value()` and in the
   request validation (`native-builtin-function-requests.ts`).
2. **Kernel: a family-supplied algorithm.** A built-in entry may carry an algorithm function handle a family
   resource supplies; its lifted body is `this` → `call <handle>`. One parameterised path in
   `native-builtin-functions.ts` / `builtin-function-bodies.ts`, no per-getter behaviour.
3. **Getter body** (new `src/runtime/wasmgc/values/regexp-accessor-bodies.ts`, reserved and filled in
   `src/backend/wasmgc/resources/native-realm-regexp.ts`): `__realm_regexp_source(this)`: a realm RegExp (the
   `isRegExp` `ref.test`) → matcher field 4; `this` is %RegExp.prototype% → `"(?:)"`; else `builtinTypeError`. The
   builder takes the matcher field and the prototype answer as operands, so the flag getters reuse it later.
4. **Escape at construction.** A context-free Wasm EscapeRegExpPattern body
   (`src/runtime/wasmgc/values/regexp-pattern-compiler/escape.ts`, the run-time twin of
   `src/regexp-compiler/source.ts`: `/` outside a class → `\/`, LF/CR/U+2028/U+2029 → `\n`/`\r`/`\u2028`/`\u2029`,
   `""` → `(?:)`), applied in #7699's `__realm_regexp_construct` through the driver's `afterCreate` (field 4 is
   mutable). Invariant: field 4 holds EscapeRegExpPattern(P) for every realm RegExp, so the getter is a field read.
   Idempotent, so `new RegExp(lb.source)` keeps the literal's text. The legacy driver use passes `afterCreate`
   unchanged (legacy bytes identical; legacy's missing escape stays as it is).
5. **Requirements** (`src/ir/program/native-realm-requirements.ts`, RegExp family): the getter joins `base` (the
   prototype's modelled keys are static, so it is always held) and `NATIVE_VALUE_INTRINSICS`; update and RUN
   `tests/issue-3518-native-realm-requirements.test.ts`.

### Reuses / removes

Reuses the kernel's accessor seeding and [[Get]] getter call, `isRegExp`'s test, `builtinTypeError`, the #7699
construct path. Removes the need for any IR special case for `source` (none is added).

### Code-quality acceptance

- One getter path through the kernel; no member-read arm for `source` in `src/ir/`.
- The getter builder is parameterised (field, prototype answer); the escape is one builder.
- No function over 80 lines added; no file past its LOC budget without a dated grant the review accepts.
- New files in `scripts/compiler-boundaries.json`.

### Correctness acceptance

`tests/issue-7739-prepared-regexp-source.test.ts` against node: acorn L242–243
(`new RegExp(lineBreak.source, "g")` then `.exec` / `lastIndex`); `/a\/b/.source`; `new RegExp("a/b").source`;
`new RegExp("").source`; `new RegExp("\n").source`; `RegExp.prototype.source === "(?:)"`;
`Object.create(/a/).source` throws a TypeError; a program redefining `source` on an instance reads its own.
`check:prepared-bytes` changes only for programs holding the RegExp family; gc/standalone corpora 0 rows.

Size: ~340 changed lines (planner's estimate, not measured).

## Follow-up (own issues)

- **Record kernel aborts in the IR site table.** The kernel's named aborts (`…:builtins:unmodelled:<catalog id>`) are
  found by the trap's innermost frame, not through `__js_value_unsupported_site`. That table is minted while the IR is
  lowered (`AbortBodies.site`), and the realm is built later, in the backend. Recording kernel rows needs a channel
  from the realm requirements back into that table. The frame names the row but not the key.
- **Complete rows could prove their own misses.** `provenOwnMisses` covers only `Object.prototype` method names on a
  constructor. A row whose catalog entry is complete could answer every key the catalog does not list, instead of
  aborting.
- **A built-in getter called through `Function.prototype.call`.**
  `Object.getOwnPropertyDescriptor(RegExp.prototype, "source").get.call(r)`, and the same for `flags`, end at the IR's
  recorded site (`__js_value_unsupported_at` ← `__realm_builtin_caller`), reason "call through a value of a built-in
  the realm cannot call" (probed 2026-12-03). That is a named abort and never a wrong answer. Reading through the accessor
  (`r.source`, `r.flags`), and reading the getters' `name`, `length` and `set`, agree with node.
- **BigInt is not in the realm catalog.** `String(BigInt)` and `BigInt.call(null, "7")` through a value answer a
  ReferenceError that a `catch` sees, where node returns. That is a wrong answer, not a trap.

## Scope widened (lead, 2026-12-03)

acorn M1 also traps on `.flags` and `.global`. The getter mechanism of steps 1–3 is extended:

- **Flag getters.** The eight flag getters `hasIndices`, `global`, `ignoreCase`, `multiline`, `dotAll`, `unicode`,
  `unicodeSets` and `sticky` (§22.2.6.x) use the same body builder as `source`, with different operands. A realm
  RegExp answers its flag's bit from the matcher's flags word, as a realm boolean. %RegExp.prototype% answers
  `undefined`. Any other receiver throws a TypeError.
- **`flags`.** `flags` (§22.2.6.4) runs the spec algorithm exactly. It reads the eight keys on `this` through the
  kernel's [[Get]], applies the realm's ToBoolean, and appends the flag of each truthy one, so an own or redefined
  flag property is honoured, and a flag getter that throws propagates its throw.
- **Named aborts (general kernel change, its own commit `fd6ae92c`, widened in the review fixes).** Each identity-only
  or fixed realm entry or object gets an abort function named for its row, `<realm>:builtins:unmodelled:<catalog id>`.
  One kernel dispatch, `builtins:unmodelled`, calls it. The rows are the constructors, %RegExp.prototype%,
  %Date.prototype%, the global object, and `Object` (fixed). The dispatch is reached from:
  - an own-key miss (findOwn, deleteOwn, a define's lookup);
  - its own keys, extensibility and [[Prototype]] link (`abortIfUnmodelled`);
  - a write to a fixed row (`abortWhereFixed`);
  - the own-names list of a partial receiver that has a row abort.
- **`lastIndex`.** It is an own data property and already worked; the test covers it.

## Deviations

- **Step 2.** The kernel takes the supplied functions as one dependency, `NativeBuiltinFunctionDependencies.algorithms`
  (by catalog id, `(this) -> value`). An entry with one gets an `algorithm` body of `this → call <handle>`. The lifted
  transport is unchanged.
- **Step 3.** The getters have their own resource, `native-realm-regexp-accessors.ts`, apart from the RegExp object
  resources, and are reserved for the getters the realm holds.
  - A realm can hold the family without creating a RegExp, and then no carrier exists. `buildRegExpAccessorBody`
    takes the RegExp arm as an optional operand and leaves it out in that case.
  - The prototype test is the kernel's SameValue. The TypeError reuses the kernel's "incompatible native builtin
    function" literal.
  - `flags` has its own builder, `buildRegExpFlagsBody`, because its shape differs.
  - The Prepared plan requests the dynamic value owner's ToBoolean when the realm holds `flags` or converts property
    descriptors. Both consumers share the emitted function.
- **Step 1, absent setter.** The request side needed no validation change beyond the type (`set?`). A getter-only
  accessor's absent setter is the descriptor body's absent-setter slot, `ref.null.extern`, as the prototype seeder
  writes it.
  - The first version seeded the realm's `undefined` there. OrdinarySet then found a setter and called it, so a
    sloppy-mode write threw. Review finding 1, fixed.
  - `familyObjects` used to hard-code "no accessor on a family object". It now seeds one wherever its getter is held.
- **One flag table.** `RE_FLAGS` (`src/runtime/contracts/regexp-bytecode.ts`) is the one table of
  `[getter, character, bit]`. The catalog, the getters and the run-time flag parse (`construction.ts`) all read it.
- **One LineTerminator table.** `RE_LINE_TERMINATOR_ESCAPES` (same file) is the one table of LineTerminator escapes.
  The compile-time escape (`src/regexp-compiler/source.ts`) and the run-time one (`escape.ts`) both read it. An
  exhaustive comparison of the rewritten `source.ts` against the previous one over every string up to length 5 of
  10 relevant characters (111,111 strings) found no difference.
- **Step 4.** The escape runs as planned, as `__regexp_escape_source(regexp) -> regexp` (reserved by the pattern
  compiler, called as the driver's `afterCreate`), and rewrites field 4 in place. Its count walk also records
  whether any unit changes. A pattern that is already its own escape keeps its string, with no allocation and no
  second walk.
- **Named abort: frame, not site table.** See Follow-up. The frame names the catalog row but not the key.
- **BigInt rows skipped.** BigInt is not in the realm catalog at this base. See Follow-up.
- **Tests.** `tests/issue-7689-prepared-regexp-values.test.ts` asserted that `/a/.source` traps. That row is gone.

## Review

Adversarial review (fresh context, 2026-12-03), verdict **FAIL**. Each finding was fixed or rebutted as follows.

| # | Finding | Outcome |
| --- | --- | --- |
| 1 | DEFECT: a sloppy-mode write to a getter-only accessor threw | Fixed: the absent setter is `ref.null.extern`; the `undefinedGlobal` operand of `RealmFamilyOperands` is gone. A sloppy row and a strict row are tested. |
| 2 | Two filled ToBoolean copies | Fixed: one, reserved by the source-object pack (`toBooleanUser`), handed to `flags`. |
| 3 | Two parallel flag-order tables | Fixed: one `RE_FLAGS` table of `[getter, char, bit]` in `src/runtime/contracts`. |
| 4 | Raw traps left in `abortIfUnmodelled`, `abortWhereFixed` and own names | Fixed: all go through the named row abort. The remaining partial-row case was closed during integration testing below. |
| 5 | Result wrongly said `get.call(r)` ends at a bare `unreachable` | Corrected: it ends at an IR-recorded site. Follow-up states the `.call` gap. |
| nit | `storage` re-emitted per row | Fixed: one kernel dispatch function evaluates it once. |
| nit | `ref.eq` always true for a single row | Fixed: one row is called directly. |
| nit | Entry and object lists near-copies | Fixed: one list of `{ abort, storage }`. |
| nit | escape flattens again | Rebutted: `afterCreate` receives only the carrier (`driver.ts`, shared with the legacy JS-host adapter), so handing it FLAT would change that shared contract for one flatten per construction. |
| nit | escape allocates when nothing changes | Fixed: no allocation then. |
| nit | `LINE_TERMINATORS` duplicate | Fixed: `RE_LINE_TERMINATOR_ESCAPES`. |
| nit | Tests missing rows | Fixed: %GlobalObject%, %Date.prototype%, own names and fixed-write abort rows; the getters' name, length and `set`; a prototype-redefined `global` in `flags`; a throwing flag getter. |
| nit | Follow-up entries missing | Fixed: both added. |

The initial review fixes are in commit `d7151554`. Integration testing closed the three delta-review findings:

- An inherited getter returning zero leaves its flag clear. A nonempty string, a nonzero number and an object set
  their flags. The same conversion controls descriptor attributes. The integrated compiler in #7821 also tests
  zero, nonzero and wide BigInts from its additional BigInt implementation.
- Complete own-name queries for partial String and Array prototypes now call their catalog row's named abort.
  Enumerable keys and ordinary objects keep their own-key behavior.
- The compile-time flag parser reads `RE_FLAGS` alongside the runtime pattern compiler.

Release review of `59fe65fb` (fresh context, 2026-12-05), verdict **REQUEST_CHANGES**:

| # | Finding | Outcome |
| --- | --- | --- |
| 1 | The "realm needs ToBoolean" demand is stated twice (the planner in `native-string-values.ts`, the held-getter filter in `native-realm.ts`), and its two consumers treat a missing ToBoolean differently | Fixed: `heldRegExpAccessors(intrinsics)` (`native-realm-regexp-accessors.ts`) is the one held-getter query, and `nativeRealmNeedsToBoolean(intrinsics, features)` (`native-source-objects.ts`) the one demand predicate the planner asks; both consumers fail with a message (`missingToBoolean`, and the source objects' existing guard). `check:prepared-bytes` is identical to `59fe65fb`. |
| 2 | The throw in `native-realm-arrays.ts` for a partial own-names row without its abort cannot fire | Rebutted: it states a cross-module invariant (every `partialOwnNames` id is in `unmodelledIds`) where the kernel row's `unmodelledAbort` is optional for every other row. Removing it needs a non-null assertion, which RV-PR7773 rejected, or a kernel-wide retyping of `unmodelledAbort`; without either, a violation would silently drop the refusal. |
| 3 | The `realmNeedsToBoolean = false` default has one caller; two imports out of order | Fixed: the parameter is required; the planner's import sits in the file's block. |
| 4 | The PR body lists 3 of the 6 changed `check:prepared-bytes` rows | Fixed in the PR body: rows 47, 73, 214, 530, 582, 804. |

## Result

Commits on `claude/inspiring-gates-0vbz2g-7739-impl`:

| Commit | What |
| --- | --- |
| `45ef6988` | `source` getter, escape at construction |
| `fd6ae92c` | named abort for an identity-only own-key miss, a kernel-only commit |
| `23b0c506` | flag getters and `flags` |
| `d7151554` | review fixes |
| `0d304552`, `627f8574`, `e37ca8e6` | merges of #7699 (`6b993f72`, `61e22f63`, `c66b98d1`) |

Files against #7699 at `c66b98d1` (`git diff --numstat`, lines added/removed):

| File | +/- | What |
| --- | --- | --- |
| `src/runtime/wasmgc/values/regexp-pattern-compiler/escape.ts` | +151 (new) | EscapeRegExpPattern at run time |
| `src/runtime/wasmgc/values/regexp-accessor-bodies.ts` | +120 (new) | `buildRegExpAccessorBody` (source and flag getters), `buildRegExpFlagsBody` |
| `src/backend/wasmgc/resources/native-realm-regexp-accessors.ts` | +109 (new) | reserve/fill of the held getters |
| `src/runtime/wasmgc/values/builtin-function-property-bodies.ts` | +57/-7 | `buildUnmodelledDispatch`, `abortUnmodelledRow` |
| `src/backend/wasmgc/resources/native-builtin-functions.ts` | +50/-3 | `algorithms`; the dispatch and one named abort per identity-only or fixed row |
| `src/backend/wasmgc/resources/native-source-objects.ts` | +45/-26 | one ToBoolean (`toBooleanUser`, `nativeSourceObjectToBoolean`) |
| `src/runtime/contracts/native-realm-catalog.ts` | +36/-4 | `accessor(…, set?)`; the 10 getters and their rows |
| `src/runtime/contracts/regexp-bytecode.ts` | +25 | `RE_FLAGS`, `RE_LINE_TERMINATOR_ESCAPES` |
| `src/backend/wasmgc/program/native-realm.ts` | +23 | wiring |
| `src/backend/wasmgc/resources/native-regexp-pattern-compiler.ts` | +17/-1 | escape reserve/fill; `afterCreate` |
| `src/runtime/wasmgc/values/builtin-function-bodies.ts`, `realm-family-bodies.ts` | +26/-12 | `supplied`, `unmodelledAbort`; absent setter `ref.null.extern` |
| `.../regexp-pattern-compiler/construction.ts`, `src/regexp-compiler/source.ts` | +10/-33 | read the shared tables |
| `src/backend/wasmgc/resources/native-realm-arrays.ts`, `realm-array-bodies.ts` | +17/-6 | a partial receiver's own names reach its row abort |
| `src/runtime/wasmgc/values/source-object-bodies.ts` | +9/-1 | `unmodelled` in the set operands |
| `native-realm-families.ts`, `native-realm-literals.ts`, `native-builtin-function-requests.ts`, `native-realm-regexp.ts`, `native-realm-requirements.ts` | +22/-11 | accessors on family objects; `"(?:)"`; `set?`; `matcher`; the getters in the family base |
| `scripts/compiler-boundaries.json` | +19/-1 | the three new src files, `clean` |
| `tests/issue-7739-prepared-regexp-source.test.ts` | +116 (new) | 7 batched tests |
| `tests/issue-7739-identity-only-named-abort.test.ts` | +38 (new) | 9 rows, the frame pinned |
| `tests/helpers/prepared-node-agreement.ts`, `tests/issue-3518-native-realm-requirements.test.ts`, `tests/issue-7689-prepared-regexp-values.test.ts` | +27/-9 | the frame; the catalog rows; `/a/.source` no longer traps |

No new arm under `src/ir/` reads a RegExp accessor; every getter is called through the kernel's ordinary [[Get]]
accessor path. No function added is over 80 lines, and no LOC or function-budget grant was needed.

Tests (2026-12-03, head `d7151554`), 342/342 across:

| Suite | Result |
| --- | --- |
| `issue-7739-prepared-regexp-source` | 7/7 |
| `issue-7739-identity-only-named-abort` | 9/9 |
| `issue-7699-prepared-regexp-constructor` | 8/8 |
| `issue-7715-prepared-regexp-exec` | 4/4 |
| `issue-7689-prepared-regexp-values` | 6/6 |
| `issue-7369-native-regexp-vm` | 9/9 |
| `issue-7364-prepared-named-refusals` | 10/10 |
| `issue-3518-native-realm-requirements` | 25/25 |
| `issue-3518-native-string-error-resources` | 11/11 |
| `issue-3518-native-realm-wrapper-storage` | 24/24 |
| `issue-3518-object-realm-algorithm-bodies` | 214/214 |
| `issue-7350-b3b0-wrapper-catalog` | 15/15 |

Five 3518 suites fail the same 46 tests as on the f5ffc019 base (the failure lists diffed equal):
`native-object-realm-declarations`, `-native-builtin-functions`, `-native-realm-object-layouts`,
`-native-realm-source-integration`, `-builtin-request-literal-authentication`.

Gates: the full chain passes (loc ×2, with `LOC_GATE_BASE` = origin/main `658d7dbd`; func; coercion; oracle;
dead-exports; compiler-boundaries inventory; import-cycles; typecheck), and `biome lint src tests` is clean.

Bytes, head `d7151554` against a base tree at `c66b98d1`:

- `scripts/byte-diff-corpus.mts --compare --corpus sample`: IDENTICAL, 0 rows differ (default 2,212 compiled + 493
  failing on both, wasi 14 + 12).
- `--corpus regexp`: IDENTICAL, 0 rows differ, 6,478 identical binaries (default 2,159 + 532, standalone 2,160 + 531,
  wasi 2,159 + 532).
- `npm run -s check:prepared-bytes` (804 programs): 3 rows differ. The other 801 are identical, including every
  refusal and throw line.

  | Row | Program | Why it changed |
  | --- | --- | --- |
  | 73 | `function k() { return /a/; } k();` | holds the RegExp family: the getters, their entries and accessors |
  | 530 | `try { var a = [1]; a[5] = 2; } …` | holds identity-only %Array%: the named abort and its dispatch |
  | 582 | `new Number(1) == v` | holds identity-only %Number%: the named abort and its dispatch |

Not done or open: see Follow-up. The adversarial review ran (see Review) and its findings are fixed or rebutted. A
second review of the fixes has not run.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with `a68afb7a38` (2026-12-05).
