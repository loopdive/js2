---
id: 7951
title: "Prepared path: a String object's virtual index properties and a string's own keys by string key (#7350 B3c)"
status: done
completed: 2026-12-09
sprint: current
created: 2026-12-09
updated: 2026-12-09
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
parent: 7350
related: [7350, 7561, 7693, 7739]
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
  index and `length`. A computed string key on a string reads through `stringKeyRead`
  (`string-own-properties.ts`, next to #7693's constant and Number reads), which shares `onLengthKey` and the realm's
  canonical index read (`js.object.string-primitive-index`) with the own-property query. #7693's Number and constant
  reads stay the one primitive read path; the stack's duplicate primitive reader is dropped.
- **Kept guards**: `unlessStringObject` still guards operations that read stored entries alone (properties maps,
  `Object.keys`, array-likes), and `defineProperty` of an index.

Code-quality acceptance: no second primitive index reader beside #7693's; one index-key formatter; no dead selector,
parameter or field left behind by the removed guard (`stringIndexChain`, `isStringObject`'s `inheritedKey`,
`OwnPropertyQuery.operation`).

Correctness acceptance: the focused node-agreement tests in `tests/issue-7350-computed-wrapper-guard.test.ts`,
`tests/issue-7561-wrappers.test.ts`, `tests/issue-7354-p1-method-values.test.ts`,
`tests/issue-7579-array-literals.test.ts` and `tests/issue-7693-string-members.test.ts` pass; the ES5 subset has no
pass → fail.

## Result

ES5 subset above, same harness, main `686905a4ea` vs this branch: 283 → 291 pass, 0 pass → fail. New passes:
`Object/getOwnPropertyDescriptor/15.2.3.3-3-14.js`, `Object/getOwnPropertyNames/15.2.3.4-4-40.js` … `-44.js`,
`String/S15.5.5.1_A3.js`, `String/S15.5.5.1_A4_T2.js`.
