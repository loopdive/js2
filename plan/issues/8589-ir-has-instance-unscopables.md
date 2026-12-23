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
related: [8119, 8129, 7934, 7560, 7354]
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
  # 2026-12-23 (#8589, merge with #8547): +34 lines. Catalog data only: the two ids, the `UNSCOPABLES_OBJECTS` table, the
  # %Array.prototype[@@unscopables]% row (moved here from realm-unlisted-members.ts, now a key of the base row), the
  # native @@hasInstance row, Array.prototype's symbol key in `withSymbolKeys` and one appended selector.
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
