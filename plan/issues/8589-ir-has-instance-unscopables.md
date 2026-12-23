---
id: 8589
title: "Prepared IR path: Function.prototype[@@hasInstance] (OrdinaryHasInstance) and Array.prototype[@@unscopables]"
status: done
assignee: ttraenkler/claude
created: 2026-12-22
updated: 2026-12-23
completed: 2026-12-22
priority: medium
horizon: s
feasibility: easy
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8119, 8129, 7934, 7560, 7354, 8547]
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
  # 2026-12-23 (#8589, merge with #8547): +34 lines. Catalog data only: the two ids, the `UNSCOPABLES_OBJECTS` table, the
  # %Array.prototype[@@unscopables]% row (moved here from realm-unlisted-members.ts, now a key of the base row), the
  # native @@hasInstance row, Array.prototype's symbol key in `withSymbolKeys` and one appended selector.
  # 2026-12-23 (#8589 size fix, absorbed #8740): +10 lines. `SPELLED_SYMBOL_KEYED_VALUES` (by symbol, the values only a
  # read of the key by name reaches) and the appended `ARRAY_UNSCOPABLES_ID` selector; data the legalization and the
  # requirements both read, so it stays in the catalog.
  - src/ir/from-ast.ts
  # 2026-12-22 (#8589, review finding 2): +1 line, the import of `planFlatPatternReads`, which replaces the inline
  # object/array plan choice here and in `isPhase1BindingPattern`; the Prepared-lane condition itself adds no line.
---

# #8589 — Function.prototype[@@hasInstance] and Array.prototype[@@unscopables] on the Prepared path

## Problem

On the standalone Prepared path both built-ins are unheld owners (`unheldSymbolKeyOwners`): a read of the key aborts
with "the realm does not hold %Function.prototype%[Symbol.hasInstance]" / "… %Array.prototype%[Symbol.unscopables]".
The catalog row of `%Function.prototype[@@hasInstance]%` existed with no body, and `instanceof` refused any object's
own @@hasInstance. Separately, `const [x] = [1]` in a program that deletes `Array.prototype[Symbol.iterator]` took the
literal-pattern plan (no iterator) and did not throw the TypeError.

## Measurement (base)

Census (`scripts/ir-census/prepared-census.mts --harness real --jobs 1`) of 56 files on main 0c28e608c4
(2026-12-22): Function/prototype/Symbol.hasInstance (11), Array/prototype/Symbol.unscopables (5) and the 40
ES2015 `*iter-get-err-array-prototype*` files: 34/56 pass. Failing: 10 hasInstance ("the realm does not hold"; one more
is "call of a Proxy"), 5 unscopables, 6 `const`/`let`/`var`/`for` declaration rows (`WebAssembly.Exception`: the
literal plan bound without an iterator).

## Implementation Plan

- **Catalog** (`native-realm-catalog.ts`): `HAS_INSTANCE_ID` becomes a `native` callable held with itself;
  `ARRAY_UNSCOPABLES_ID` is a null-prototype data row of `true` properties (names in the new
  `src/shared/contracts/array-unscopables.ts`, which the `with` refusal list in `var-declaration-lists.ts` now reads
  instead of its own copy); Array.prototype's `@@unscopables` joins the symbol keys `withSymbolKeys` appends; both ids
  are appended selectors. New value kind `boolean`, symbol key `Symbol.unscopables`.
- **Requirements** (`native-realm-requirements.ts`): both join `SYMBOL_KEYED_VALUES` (held wherever the program reads
  the key, the #8119 mechanism); a bootstrap owner (Function.prototype) counts as held. `HAS_INSTANCE_ID` joins the
  identity-tested functions. `unheldSymbolKeyOwners` drops both rows (and its now-dead `admitted` parameter).
- **Legalization** (`dynamic-function-operations.ts`): the existing instanceof walk is split into
  `instanceofOperator` (GetMethod(C, @@hasInstance): none → IsCallable + OrdinaryHasInstance, the realm's →
  OrdinaryHasInstance, any other → Call + ToBoolean) and `hasInstanceSteps` (OrdinaryHasInstance; a bound function
  recurses once into InstanceofOperator of its target, a second level is the named abort). `ordinaryHasInstance` is
  exported and is the body of the `functionHasInstance` rung (`builtin-method-algorithms.ts`, next to
  `prototypeOf`), registered in `heldBuiltinRungs`. No second prototype walk.
- **Own-property guard** (`own-property-guards.ts`): a computed key that is a Symbol at run time meets none of the
  string `*_UNHELD_KEYS` (`stringKeyed`), so `verifyProperty(Function.prototype, Symbol.hasInstance)` is exact.
- **Backend**: the kernel seeds `@@hasInstance`/`@@unscopables` (`SEEDED_SYMBOLS`), a `boolean` property value (a
  boxed Boolean) and a null-prototype family object (`realmFamilyAllocation`).
- **Literal pattern** (`literal-pattern-plan.ts`): in a program that may patch Array.prototype or Object.prototype
  (`sourceMayPatchPrototype`), an array literal source has no plan (its iterator and holes read them), and an object
  literal source has none where a key is missing (Object.prototype only), so those declarations take the iterator
  protocol or an ordinary [[Get]]. (Review finding 2) On the Prepared lane a pattern over a non-literal source always
  reads a dynamic value (`lowerDeclarationPattern`): the typed readers demoted there and left an `unreachable` body.
  `planFlatPatternReads` (`binding-pattern-plan.ts`) is the one object/array choice of the typed readers.
- **GetMethod** (`dynamic-symbol.ts`): `getMethod` is the one GetMethod(@@name) read of `unlessSymbolProtocol`,
  `exoticToPrimitive` and `instanceof`.

Acceptance: the 21 files pass; ES5 guard 0 pass→not-pass; code quality: one OrdinaryHasInstance walk shared by
`instanceof` and the method, one unscopables name list, no new IR instruction kind.

## Result

Census, same 56 files, branch vs base on main 0c28e608c4: 34 → 55 (+21: 10 hasInstance, 5 unscopables, 6
declaration rows). Remaining: `value-get-prototype-of-err.js` (Proxy call).

After the adversarial review (verdict FIX-FIRST, 9 findings; all fixed, #9 filed as
[#8630](8630-ir-with-unscopables-runtime.md)), on merge head d664c88dbe (main 3639247a26 merged), 2026-12-22,
`prepared-census.mts --harness real --jobs 2`:

| set | base | branch | pass→not-pass |
|---|---|---|---|
| review's 62 instanceof/bind/hasInstance/unscopables + 14 patched-prototype destructuring files (base 0c28e608c4) | 42 | 72 | 0 |
| ES2015 sample rows with dstr/destructuring/instanceof in the path, 253 files (`w15/s15-base.jsonl`, main 6609241946) | 209 | 216 | 0 |
| **ES5 guard**, full 1,200-file sample (`w15/s5-base.jsonl`, main 6609241946) | 1,059 | 1,061 | **0** |

The author's own ES5 guard before the review (head fda98f923d, base main 0c28e608c4, same sample and base file):
1,059 → 1,061, 0 pass→not-pass.

Size (`Symbol` + `bind` program, `instanceof` sites 1 vs 5; `.tmp/r8589/sz.mts`): per extra site base 857 B, branch
before the review 2,357 B, now 1,318 B: one OrdinaryHasInstance walk per InstanceofOperator, and a bound function's
target takes its own (one level; a second is the named abort). Without `bind`: base 804 B, now 848 B.

Tests: `tests/issue-8589-ir-has-instance-unscopables.test.ts` (node agreement, incl. the review's destructuring
probes); updated `tests/issue-3518-native-realm-requirements.test.ts`, `tests/issue-7934-prepared-symbol-values.test.ts`,
`tests/issue-7560-bind.test.ts`: its row `instanceof a bound function` is now a node-agreement row; its five rows
`new of a bound function`, `a bound Array.prototype method's missing body`, `a sloppy target given undefined as its
bound this`, `bind off a function expression` and `a static of Function the realm lacks` already fail on main
6609241946 (run 2026-12-22) and are `it.fails` until that file's own refresh.

## Merge with #8547 (2026-12-23)

Main's #8547 already had the boolean value kind, `realmStorageKey` over every well-known symbol, null-prototype
allocation and the %Array.prototype[@@unscopables]% row, as an *unlisted* member (a key only where a program lists
Array.prototype's own keys). Resolution: main's backend as is (this branch's `SEEDED_SYMBOLS`, `boxedBooleanTypeIdx`
operand and allocation change dropped); main's row moves into `arrayRows` with its names from
`src/shared/contracts/array-unscopables.ts` (the one list, which the `with` refusal reads too), and Array.prototype's
`@@unscopables` joins `withSymbolKeys` through `UNSCOPABLES_OBJECTS` (review finding 7's table), so the key is the
base row's in every program (and, as before, after `@@iterator` in a complete row). The unscopables selector is gone
(#8547's `COMPLETE_ROW_VALUES` holds a non-selector row); `HAS_INSTANCE_ID` keeps its appended selector (the identity
test reads it). On the merge (main 583772d322): the 76-file set 72 pass, the ES5 98-file subset 98 → 98 (0 lost vs
`w15/s5-base.jsonl`). A no-feature program is main's bytes less main's dead `[Symbol.hasInstance]` literal global
(-88 B): the native @@hasInstance row is held with itself, no longer in every realm.

## Merge with main d92547eaee (2026-12-23)

Two conflicts, both resolved as main's structure with this branch folded in:

- `src/ir/program/dynamic-function-operations.ts`, the `dynamic-realm-calls.js` import: #8347 (d1c77fcdb5) moved
  `callWithList` there; this branch imports `argumentOf` and `callbackCall` from the same module. One import.
- `src/runtime/contracts/native-realm-catalog.ts`, the tail of `NATIVE_INTRINSIC_SELECTORS`: #8221's live Number
  predicates (a39a4af9ad) appended `NUMBER_PREDICATES`; this branch appended `HAS_INSTANCE_ID`. Main's selectors keep
  their indices, `HAS_INSTANCE_ID` (and the size fix's `ARRAY_UNSCOPABLES_ID`) follow.

## Size fix: hold @@hasInstance / @@unscopables only where the source spells the key (2026-12-23)

Built as #8740 (id reserved by the allocator) and absorbed here, so the PR that added the growth also removes it;
#8740 has no issue file of its own, and its test is `tests/issue-8589-spelled-symbol-keyed-values.test.ts`.
The numbers below were taken on 05307c6cea + the change; the re-measurement on the merge with main d92547eaee is the
last subsection.

### Problem

This branch, before the fix, made the realm hold Function.prototype[@@hasInstance] (a native function) and
Array.prototype[@@unscopables] (a 16-property data object) far more often than any program can observe them:

- `heldSymbolKeyedValues` held every symbol-keyed value of a held owner wherever %Symbol% was held (any non-isolated
  `Symbol.x` read), and counted Function.prototype, a bootstrap owner, as always held;
- the Array family's computed-key pin (`pinDataMethods`, `methods(prototype, "computed")`) held every value of
  Array.prototype's row, the @@unscopables object included, in any program with a computed read;
- `instanceof` (with Symbols admitted) named the @@hasInstance value for its identity test, and test262's own
  `Test262Error` constructor runs `this instanceof Test262Error`;
- the `functionHasInstance` rung named it at every call through a value in a program that names `Symbol`.

### Measurement (base)

A local size probe, `sz.mts` (Prepared, standalone, unoptimized), main before #8588 = 583772d322 vs #8588's head
05307c6cea, 2026-12-23:

| program | main before #8588 | #8588 |
|---|---|---|
| `var k = Symbol.iterator;` | 49,969 | 50,959 (+990) |
| `var s = Symbol("x"); var t = typeof s;` | 50,691 | 51,682 (+991) |
| `[1, 2][Symbol.iterator]()` + for-of | 81,598 | 83,223 (+1,625) |
| `function F() {}` + `Symbol("q")` + instanceof | 53,031 | 53,963 (+932) |
| `Reflect.ownKeys(Array.prototype)` + @@unscopables descriptor | 108,760 | 108,874 (+114) |

59 test262 files (30 of the ES5 guard subset, 29 ES2015 sample passes), real harness: +79,517 B in total, every file
larger (+218 to +4,684 B).

### Implementation Plan

One notion, "the source reads the key by name", decided once on the source survey and read by the legalization; the
realm learns it from the read itself, which names the values (the realm holds what is named).

- **Survey** (`src/ir/objects/source-plain-objects.ts`): `ProgramObjects.symbolKeys`, the well-known symbols the
  source spells as `Symbol.<name>` (one test, which `iteratorKey` reads too; `wellKnownSymbolNamed` in
  `runtime/contracts/well-known-symbols.ts` names the symbol),
  and @@unscopables where a `with` statement's HasBinding reads it. Predicate `readsSymbolKey`
  (`dynamic-value-kinds.ts`).
- **Catalog** (`native-realm-catalog.ts`): `SPELLED_SYMBOL_KEYED_VALUES`, by symbol the values only such a read
  reaches, each with its owner (@@hasInstance's function, the @@unscopables object); `ARRAY_UNSCOPABLES_ID` gets an appended selector so a
  read can name it. `UNSCOPABLES_OBJECTS` becomes module-private.
- **Legalization**: `readSpelledValues` (`dynamic-symbol.ts`) names the values a symbol-keyed walk may find because
  the source reads their key and the realm holds their owner (`heldSpelledValues`, the one owner predicate
  `unheldSymbolKeyOwners` also reads); the two walks that consult `unheldSymbolKeyOwners` call it, `accessSymbolKey`
  (`dynamic-member-access.ts`: get, set, delete, `with`'s HasBinding) and `unlessUnheldOwnKey` (`own-property-guards.ts`:
  define, descriptor, hasOwn). `unheldSymbolKeyOwners` gets back main's two rows (Function.prototype for @@hasInstance
  where a value may be a function, Array.prototype for @@unscopables where the program holds arrays), each only where
  the source does not read the key, and with them its `admitted` parameter. The rung and `instanceof`'s identity test
  (`ordinaryHasInstanceTest`) exist only where the source reads `Symbol.hasInstance`; elsewhere an absent method is the ordinary
  path.
- **Requirements** (`native-realm-requirements.ts`): `SYMBOL_KEYED_VALUES` and `heldSymbolKeyedValues` are main's
  again (no #8589 rows, no bootstrap clause); `pinDataMethods` never pins a spelled value.

Why this shape: the selector use `js.object.well-known-symbol` cannot tell a program's read from the lowering's own
(instanceof's GetMethod, the unheld-key guards' key comparisons), so a rule keyed on it would hold the value for
every `instanceof`. The realm holds what is named, so the walks that assume the value is held name it (same pattern
as the root descriptor `constantRead` names for an inherited Object.prototype key). Naming at the source's read
instead would miss a read in a function the selector refuses (an abort body), while another function's computed
read relies on the value: `function f() { with ({}) { function g() {} } return Symbol.unscopables; }` plus
`[][Symbol[k]]` answered `undefined` that way.

Acceptance: the five programs above back to main's size or below; 0 pass→not-pass on the 76-file #8589 set (72) and
the ES5 98-file subset (vs `w15/s5-base.jsonl`); the #8589, #7934, #3518 (realm requirements, well-known symbols)
and #8547 tests pass; a program that cannot read either key holds neither value, and a read of the key by a key known
only at run time is the named abort. Code quality: one survey set and one predicate, one catalog table read by the
legalization and the requirements, one naming helper shared by the two walks that consult the unheld owners, no new IR instruction kind; net no growth of
`native-realm-requirements.ts`.

### Result

Same probe, same bases, 2026-12-23:

| program | main before #8588 | #8588 | this |
|---|---|---|---|
| `var k = Symbol.iterator;` | 49,969 | 50,959 | 49,867 |
| `var s = Symbol("x"); var t = typeof s;` | 50,691 | 51,682 | 50,600 |
| `[1, 2][Symbol.iterator]()` + for-of | 81,598 | 83,223 | 81,508 |
| `Symbol("q")` + instanceof | 53,031 | 53,963 | 52,954 |
| `var k = "iterator"; var s = Symbol[k]; f[s]` | 57,653 | 57,805 | 57,563 |
| `Reflect.ownKeys(Array.prototype)` + @@unscopables descriptor | 108,760 | 108,874 | 108,629 |
| `Function.prototype[Symbol.hasInstance]` + call (reads the key) | 56,535 | 57,643 | 57,646 |

59 test262 files, real harness: #8588 +79,517 B over main-before, this +11,025 B (40 files smaller than main-before,
19 larger). The remaining growth is #8588's bound-function `instanceof` (a bound target's InstanceofOperator, where
main aborted), inlined per `instanceof` site in programs that call `bind`: +133 B to +2,088 B per file
(`Test262Error`, `isWritable`, `isConfigurable` each carry one). That is functionality, not a held value; making it
one shared walk is left to its own issue.

Run time (`perf.mts`, median of 7 runs, 300k `instanceof` in a Symbol program; 20k for-of in a `Symbol.iterator`
program): within noise of main-before.

Census (`prepared-census.mts --harness real --jobs 2`) on 05307c6cea + this change:

| set | #8588 | this | pass→not-pass |
|---|---|---|---|
| #8589's 76-file set | 72 | 72 | 0 |
| ES5 98-file subset (vs `w15/s5-base.jsonl`) | 98 | 98 | 0 |

Behaviour against #8588 where the source reads neither key: a read of Function.prototype's or Array.prototype's
@@hasInstance / @@unscopables by a computed key is the named run-time abort again (main's), where #8588 answered it. And
where a complete Function.prototype row holds the realm's @@hasInstance without the key being read (`Reflect.ownKeys`
of an unknown value, or a copy source's keys, in a program that holds Function.prototype), `instanceof` finds it and
its call is the run-time abort "call through a value of a built-in the realm cannot call" (main aborted there too, with
"an object's @@hasInstance, which the realm does not honour"). The 130 ES2015 sample passes that use `Reflect`,
`Object.assign`, spread or `getOwnPropertySymbols` all still pass.

Tests: `tests/issue-8589-spelled-symbol-keyed-values.test.ts` (which programs hold each value; the abort; node
agreement for `instanceof` with a computed @@hasInstance and `with` over an array without the key); unchanged and
passing: `tests/issue-8589-ir-has-instance-unscopables.test.ts`, `tests/issue-7934-prepared-symbol-values.test.ts`,
`tests/issue-3518-native-realm-requirements.test.ts`, `tests/issue-3518-native-well-known-symbols.test.ts`,
`tests/issue-8547-prepared-own-keys-of-builtins.test.ts`.

### Re-measured on the merge with main d92547eaee (2026-12-23)

A local size probe, `sz.mts` (Prepared, standalone, unoptimized), main d92547eaee vs this branch:

| program | main | this | Δ |
|---|---|---|---|
| no Symbol (`for` loop) | 24,797 | 24,709 | -88 |
| `var k = Symbol.iterator;` | 50,740 | 50,631 | -109 |
| `var s = Symbol("x"); var t = typeof s;` | 51,448 | 51,353 | -95 |
| for-of over an array | 52,129 | 52,041 | -88 |
| `[1, 2][Symbol.iterator]()` + for-of | 82,506 | 82,416 | -90 |
| `instanceof` without Symbol | 25,478 | 25,390 | -88 |
| `Symbol("q")` + instanceof | 53,737 | 53,639 | -98 |
| `var k = "iterator"; var s = Symbol[k]; f[s]` | 58,402 | 58,312 | -90 |
| `Reflect.ownKeys(Array.prototype)` + @@unscopables descriptor | 109,759 | 109,644 | -115 |
| `Function.prototype[Symbol.hasInstance]` + call (reads the key) | 57,356 | 58,582 | +1,226 |

The one larger program spells `Symbol.hasInstance`: it holds and calls the native function, where main aborts.
The 33 local node-agreement probes written for the fix give the same verdicts as on 05307c6cea + the change.

| set (`prepared-census.mts --harness real --jobs 2`) | before the merge | this | pass→not-pass |
|---|---|---|---|
| the 76-file set | 72 | 72 | 0 |
| ES5 98-file subset (vs `w15/s5-base.jsonl`) | 98 | 98 | 0 |

### Second size review (2026-12-23)

Verdict FIX-FIRST: one major finding, no wrong answer in 66 node-agreement probes. Resolved in 937fb02983, then
measured on the merge with main 6630dc370 (main's #8523 `unlessUnheldOwnKey` taken, its `whereUnheld` replacing
this branch's `stringKeyed`; the merges with a1c72ef6b3 and 5e2d1d8225 before it gave the same verdicts).

| # | finding | resolution |
|---|---|---|
| 1 (major) | a `with` (or a spelled `Symbol.unscopables`) held Array.prototype's @@unscopables object in a program that holds no array: +3,758 B (`with` over a plain object) | `SPELLED_SYMBOL_KEYED_VALUES` keeps owner → value pairs; one owner predicate (`heldSpelledValues`, `dynamic-symbol.ts`) decides both the values `readSpelledValues` names and the owners `unheldSymbolKeyOwners` lists. Pinned in `tests/issue-8589-spelled-symbol-keyed-values.test.ts` |
| 2 | a Symbol program's `instanceof` is slightly larger than main (+48 B, +126 B) | new behaviour, stated below; one shared InstanceofOperator walk is [#8785](8785-ir-shared-instanceof-operator.md) |
| 3 | with a complete Function.prototype row and an unspelled key, `instanceof` aborts (main too) | not taken: gating the identity test on `listsOwnKeys` fixes the probe (+16 B) but costs +756 B on `Reflect.ownKeys(Array.prototype)` + `instanceof`; the exact condition is the requirements' (`reachCompleteRows`). Filed in #8785 |
| 4 | `spelledSymbolKey` copied `wellKnownSymbolNamed` | `wellKnownSymbolNamed` moved to `runtime/contracts/well-known-symbols.ts` (`wellKnownSymbolId` is built on it); the survey's one-user helper is inlined |
| 5 | `ts.isWithStatement` tested twice | tested once |
| 6 | `realmsOwn` did not say what it returns | `ordinaryHasInstanceTest`, returning `{ instrs, cond }` like `identityTest` |

Sizes (`sz.mts`, Prepared standalone, unoptimized), main 6630dc370 vs this branch merged with it:

| program | main | this | Δ |
|---|---|---|---|
| no Symbol (`for` loop) | 24,797 | 24,709 | -88 |
| `var k = Symbol.iterator;` | 50,740 | 50,631 | -109 |
| `var s = Symbol("x"); var t = typeof s;` | 51,448 | 51,353 | -95 |
| for-of over an array | 52,325 | 52,237 | -88 |
| `[1, 2][Symbol.iterator]()` + for-of | 82,683 | 82,593 | -90 |
| `instanceof` without Symbol | 25,478 | 25,390 | -88 |
| `Symbol("q")` + instanceof | 53,737 | 53,639 | -98 |
| `var k = "iterator"; var s = Symbol[k]; f[s]` | 58,402 | 58,312 | -90 |
| `Reflect.ownKeys(Array.prototype)` + @@unscopables descriptor | 109,473 | 109,334 | -139 |
| `Function.prototype[Symbol.hasInstance]` + call (reads the key) | 57,356 | 58,582 | +1,226 |
| review d3: `Symbol("q")` + `with` over a plain object | 77,268 | 77,180 | -88 |
| review a09: `with` over an object with its own @@unscopables | 75,853 | 75,765 | -88 |

New behaviour that costs bytes where main aborted or answered without it: an object's own @@hasInstance is called
(review a30, 4 `instanceof` in a Symbol program: +48 B; b02, `Reflect.ownKeys` of unknown values: +126 B), a bound
target's InstanceofOperator (a29: +1,359 B), and programs that spell `Symbol.hasInstance` / `Symbol.unscopables` hold
the value (+116 B to +1,234 B). The 69 review probes on the merge: 0 wrong answers, 0 correct → abort vs main (24
abort → correct, 14 correct on both, 31 the same abort or refusal). Census on the merge (`--harness real --jobs 2`):
the 76-file set 72 pass; ES5 98-file subset 98/98, 0 pass→not-pass vs `w15/s5-base.jsonl`.
