---
id: 8129
title: "Prepared IR path: String iterators (String.prototype[@@iterator], %StringIteratorPrototype%) on the iterator-object mechanism"
status: done
assignee: ttraenkler/claude
created: 2026-12-18
updated: 2026-12-18
completed: 2026-12-18
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8126, 8127, 8119, 8114, 8109, 8115]
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
  # 2026-12-18 (#8129): +25 lines. The String.prototype[@@iterator] row (with String.prototype's rows in
  # `wrapperRows`, as Array.prototype.values lives with Array.prototype), its DEFAULT_ITERATORS row, the stringIterator brand, the
  # %StringIteratorPrototype% native member and the three appended selectors: each a row of a catalog table.
  - src/ir/from-ast.ts
  # 2026-12-18 (#8129): +4 lines. lowerForOfStatement sends a static string to the dynamic for-of on the carrier; the
  # arm is two operands of the one existing branch.
---

# #8129 — String iterators on the Prepared path

## Problem

On the standalone Prepared path (`TEST262_COMPILER_PATH=ir`) no program reaches %StringIteratorPrototype%:
`String.prototype[@@iterator]` is an unheld owner (`unheldSymbolKeyOwners`, "the realm does not hold
%String.prototype%[Symbol.iterator]"), a Symbol key read off a string is "member read with a computed key of a
string", GetIterator of a String is "for-of over a string" / "Array.from over a string", and the front end's for-of over
a static string either refuses (`ir/from-ast: for-of over string with a var head`) or takes the JS-host `iter-host`
arm (the Prepared from-ast resolver has no `stringForOfPlan`), which ends in "callable __iterator was not reserved"
(a whole-program emission failure) or "box of a non-primitive value".

## Measurement (base)

Subset census, 287 files (`.tmp/subset.txt`): `built-ins/StringIteratorPrototype/**`,
`built-ins/String/prototype/Symbol.iterator/**`, `language/statements/for-of/string-*.js`, the ES2015 files that spell
a string iteration (`for (… of "…")`, `Array.from("…")`, `[…] = "…"`, `new String` iterated, `String.prototype[Symbol.iterator]`),
and as guards `built-ins/{Array,Map}IteratorPrototype/next/**`, `built-ins/Array/from/**` and the first 80
`language/statements/for-of/*.js`. Base main `da995e6f7` (2026-12-18, `/home/user/wt-base`,
`prepared-census.mts --harness real --jobs 1`): 174 pass.

The string family itself (17 files: StringIteratorPrototype 7, String/prototype/Symbol.iterator 6, for-of/string-* 3,
`S12.2_A11`) passes 1 on base: every StringIteratorPrototype and Symbol.iterator file fails on the unheld
@@iterator or the computed Symbol read off a string, the for-of files on the `var`-head refusal.

## Implementation Plan

Follow #8126's "next slice": a fourth iterator-object family on the same carrier, no copy of its code.

- **Contracts** (`src/runtime/contracts/iterator-objects.ts`): `ITERATOR_OBJECTS.String` (prototype
  `StringIteratorPrototype`, tag "String Iterator", brand `stringIterator`, create `js.object.create-string-iterator`).
  Every table keyed by `ITERATOR_OBJECT_KINDS` (catalog rows, held families, backend create rows, `WHOLE_INTRINSICS`,
  the carrier's reservation) picks it up.
- **Catalog**: `STRING_ITERATOR_ID` (`%String.prototype[@@iterator]%`, named `[Symbol.iterator]`, length 0), a row of
  String's `wrapperRows` beside String.prototype's methods; `DEFAULT_ITERATORS` gains `%String.prototype%` → it (so `withSymbolKeys` gives
  String.prototype its own `@@iterator`, filtered out where the function is not held); selectors appended.
- **IR families** (`builtin-prototype-keys.ts`): `ITERATOR_OBJECT_FAMILIES` maps each kind to the family holding it
  (`arrayIterator`, `collectionIterator`, `stringIterator`). It replaces the per-family lists in `heldIteratorNexts`
  (now one `ITERATOR_NEXTS` table), `ITERATOR_TAGS`, `FAMILY_PROTOTYPE_METHODS`, `iteratesByProtocol` and
  `holdsIteratorPrototype`.
- **Algorithms**: `dynamic-string-iterators.ts` (new) is the String source of `iteratorObjectNext`: its seek reads the
  code unit at the index and the next one (`js.object.string-char-code-at`) and gives the end past the code point
  (1 or 2 code units: `positions().inRange`); its value is `js.object.string-substring` to that end. `IterationSource`
  gains the step hook as `Seek.end` (absent: the successor, as before) and an optional `key` (a String iterator has no
  [[IterationKind]]: the step answers the value, no kind dispatch). String.prototype[@@iterator] is
  `requireObjectCoercible` (exported from `string-method-algorithms.ts`, now taking the method's full name) then
  `createStringIterator` (ToString, then the create contract).
- **GetIterator** (`dynamic-for-of.ts`): `byIterableKind` is the one kind dispatch of GetIterator and of
  `iterableOrArrayLike` (Array.from, which had a copy of it); a String passes where the family is held.
  `iteratorMethodOf` reads a String's @@iterator off String.prototype with the String as the receiver;
  `iterationByMethod` runs String.prototype's default in place (`createStringIterator`, then the protocol) on a String
  or a String object, and calls any other method a String has.
- **Member reads**: a Symbol key off a string reads String.prototype's chain (`accessSymbolKey` from the prototype) where
  the family is held; elsewhere it stays the abort.
- **Front end**: a for-of over a static string on the Prepared dynamic lane goes to `lowerForOfDynamic` on the carrier
  (`dynamicStoreOperand`, role `iterable`): every head kind, breaks, closures.
- **Gating** (`source-plain-objects.ts`): `stringIterator` is held where the checker types an iterated operand as a
  string or a String object (`iteratedOperand`: a for-of's, a spread's, a `yield*`'s, an array pattern's initializer
  or assigned value, the first argument of a keyed collection's constructor or of `Array.from` / a TypedArray's
  `from` (no other `from`: `Buffer.from(s)` or `x.from(s)` does not hold it), the receiver of `[Symbol.iterator]`; `stringTypedOf` in
  `source-dynamic-contracts.ts`). A program that iterates arrays and names `String` does not hold it; an `any` value
  that is a string at run time stays the named abort "for-of over a string".
- **Acceptance.** Correctness: `tests/issue-8129-ir-string-iterators.test.ts` (Node agreement); subset census with no
  pass → not-pass; the ES5 guard (1,200 files) with no pass → not-pass; proving programs byte-identical. Code quality:
  no copy of the iterator-object code (one `next`, one create-row factory, one prototype-row factory, one kind
  dispatch of GetIterator); the per-family lists become one table.

## Result

Census (`prepared-census.mts --harness real --jobs 1`), base main `da995e6f7` (`/home/user/wt-base`) vs this branch,
2026-12-18:

| set | base pass | branch pass | pass → not-pass |
|---|---|---|---|
| subset (287 files above) | 174 | 187 | 0 (4 files timed out or lost their child under load; each passes alone) |
| ES5 sample (`/home/user/lanes/s5.txt`, 1,200; base `/home/user/lanes/w11/s5-base.jsonl`) | 987 | 987 | 0 (2 census timeouts; both pass alone) |

`scripts/prepared-byte-identity.mts`: identical bytes for all 805 proving programs on base and branch.

Size and time (adversarial review probes p17/p18, `.tmp/rev/time.mts`: minimum of 6 instantiate + init runs; re-run
after the review fixes, 2026-12-18, base `da995e6f7` vs this branch, the same box under load of 3 lanes):

| probe | base bytes | branch bytes | base ms | branch ms |
|---|---|---|---|---|
| p17: for-of over a 200,000-element array ×20, `String(t)` named | 56,172 | 56,172 (family not held) | 2,181 | 2,134 |
| p18: the same plus `for (var c of "abc")` | refused (`var` head) | 80,884 (+44 % over p17) | — | 2,007 |

Holding the family switches the program's array loops to the iteration protocol (the cost #8126 measured for a Map
program): the binary grows by 44 %, the run time stays within the box's noise (single runs differ by ±30 %).

What remains:

- `StringIteratorPrototype/Symbol.toStringTag.js` (`verifyProperty`'s `callVector`, as #8126's tag files).
- Spread elements (`ir/from-ast: array literal with a spread element`, a mechanism of its own).
- An `any`-typed value that is a string at run time (the named abort "for-of over a string").
- A JSDoc-typed parameter (`/** @param {string} s */`) does not hold the family either: its for-of stays the same
  named abort. No test262 file depends on it.
- Follow-up: a for-of over a statically typed string binds its loop variable as a dynamic value, so a typed numeric
  accumulator in the body (`var t = 0; for (var c of s) t += c.length;`) makes the body an abort body. Binding the
  loop variable as a string is its own slice.

Tests: `tests/issue-8129-ir-string-iterators.test.ts` (code-point stepping with pairs and lone surrogates; for-of with
`var`/`let`/`const`/assignment/pattern heads over a static string and a String object; Array.from and array patterns;
RequireObjectCoercible, ToString, RequireInternalSlot, the prototypes' shape and a certain miss of `"zz" in it`; the
named abort of an `any` value; the gate); `tests/issue-3518-native-realm-requirements.test.ts` (the new native rows).
Two sibling tests asserted the old refusals and now assert the new behaviour: `tests/issue-8115-ir-for-of-var-heads.test.ts`
(a `var` head over `"ab"` now agrees with node) and `tests/issue-8083-prepared-array-from.test.ts` (`Array.from("ab")` is
no longer a named abort). #8126's Map/Set for-of program compiles to the same 379,815 bytes on base and branch.
