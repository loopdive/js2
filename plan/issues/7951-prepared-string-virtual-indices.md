---
id: 7951
title: "Prepared path: a String object's virtual index properties and a string's own keys by string key (#7350 B3c)"
status: done
completed: 2026-12-09
sprint: current
created: 2026-12-09
updated: 2026-12-15
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
parent: 7350
related: [7350, 7561, 7693, 7739]
loc-budget-allow:
  - src/backend/wasmgc/resources/native-source-objects.ts
# 2026-12-15: main sits at 1499 lines; the one new realm contract (`js.object.string-primitive-index`) is one row of
# the contract table, which lives only in this file ("a new realm-served contract is one row"), net +18 after the
# wrapper row lost its three String-index operands. Splitting the table is its own refactor.
---

# #7951 — a String object's virtual index properties on Prepared standalone

Lands the Codex draft stack PR #7753 → #7754 → #7755 (fork branches, recreated as one PR on loopdive) on current
main. One issue covers the three slices: they are one mechanism (#7350 B3c, the String exotic object's virtual
indices) and each later slice rewrites code the earlier one added.

## Problem (measured)

ES5 String subset (333 files: `test/built-ins/String/*` outside `prototype/`, the String-related
`Object.getOwnPropertyNames` / `getOwnPropertyDescriptor` / `keys` / `hasOwnProperty` / `propertyIsEnumerable` files,
the `new String(` files of `Object.defineProperty` / `defineProperties` / `create` and six String.prototype methods,
and `language/statements/for-in`), `TEST262_COMPILER_PATH=ir TEST262_TARGET=standalone TEST262_ORACLE_MODE=honest`,
2026-12-09, on main `686905a4ea`: 283 pass. Every index access on a nonempty String object was the run-time abort
`… of an object that may be a String object: needs its index properties`; `hasOwnProperty` / `propertyIsEnumerable`
on a string aborted; a computed string key on a string aborted.

## Implementation Plan

Target structure (where each piece lives, what it reuses):

- **Realm kernel** (`builtin-function-property-bodies.ts`, `native-builtin-functions.ts`): the String wrapper's
  virtual own descriptor (`buildStringVirtualOwnDescriptorDefinition`, already in `string-exotic-bodies.ts`) is a
  kernel function `stringVirtualOwn`, reserved where the realm holds String objects. `findOwn` falls back to it after a
  stored miss, so ordinary [[Get]], [[Set]], [[Delete]], own-descriptor and has-own all see the virtual indices
  through the one lookup (`findInStorage` routes through `findOwn` there). Delete of a virtual index answers false;
  writes meet the read-only descriptor through the ordinary path.
- **Own keys**: `ownKeys` prefixes a String object's indices, formatted by the realm's one index-key formatter.
  Main's formatter and small-key cache move out of the arrays resource into `NativeIndexKeys`
  (`native-realm-arrays.ts`), reserved once where arrays or a for-in over String objects need it; arrays borrow it.
- **IR**: member access drops the String-object index guard (`guardStringObjectIndices`) and main's
  `WRAPPER_DATA.stringIndexChain` selector that only that guard used. `ownPropertyOfKind` answers a string's own
  index and `length` (`stringOwnsKey`). A computed string key on a string reads through `stringKeyRead`; both live in
  `string-own-properties.ts` next to #7693's constant and Number reads and share one canonical index lookup
  (`js.object.string-primitive-index`, the realm's CanonicalNumericIndexString parse a string key needs). #7693's
  Number and constant reads stay the IR path for those keys; the stack's own Number/constant primitive reader is
  dropped. A string key that names no own property reads the held prototype behind #7692's unheld-member abort
  (`unlessUnpinned`, shared with the object arm).
- **Integrity levels**: SetIntegrityLevel skips a property already at the level (its define is a no-op), so a String
  object's frozen virtual indices never reach a define that would store them.
- **Kept guards**: `unlessStringObject` still guards operations that read stored entries alone (properties maps,
  `Object.keys`, array-likes), and `defineProperty` of an index.

Code-quality acceptance: no second reader for the keys #7693 reads; one index-key formatter; no dead selector,
parameter or field left behind by the removed guard (`stringIndexChain`, `isStringObject`'s `inheritedKey`,
`OwnPropertyQuery.operation`).

Correctness acceptance: the focused node-agreement tests in `tests/issue-7350-computed-wrapper-guard.test.ts`,
`tests/issue-7561-wrappers.test.ts`, `tests/issue-7354-p1-method-values.test.ts`,
`tests/issue-7579-array-literals.test.ts` and `tests/issue-7693-string-members.test.ts` pass; the ES5 subset has no
pass → fail.

## Result

ES5 subset above plus the String-object files of `Object/freeze`, `seal`, `isFrozen`, `isSealed`,
`preventExtensions` (344 files), same harness, 2026-12-09, main `686905a4ea` vs this branch: 290 → 302 pass,
0 pass → fail. New passes: `Object/getOwnPropertyDescriptor/15.2.3.3-3-14.js`,
`Object/getOwnPropertyNames/15.2.3.4-4-40.js` … `-44.js`, `Object/freeze/15.2.3.9-2-a-8.js`, `-2-a-12.js`,
`Object/preventExtensions/15.2.3.10-3-15.js`, `-3-5-1.js`, `String/S15.5.5.1_A3.js`, `String/S15.5.5.1_A4_T2.js`.
(The adversarial review caught `Object/freeze/15.2.3.9-2-d-3.js` going pass → fail before the integrity fix.)

Re-measured after merging main `68cde243bf` (2026-12-15), same 344 files and harness: main **311** → branch
**323**, 0 pass → fail; the twelve new passes are the ones listed above. The merge kept main's #7934 Symbol-key
split (`splitKinds`, the unheld well-known-symbol tests in `unlessUnheldOwnKey`) and dropped the String-object index
guard from its new computed-key path, as above.
