---
id: 8507
title: "Object.values and Object.entries on the Prepared path"
status: done
completed: 2026-12-22
created: 2026-12-22
updated: 2026-12-23
priority: high
feasibility: medium
reasoning_effort: medium
horizon: s
sprint: Current
task_type: implementation
area: ir
language_feature: object-statics
goal: ir-full-coverage
related: [8370, 8399, 8501]
depends_on: [8370]
# 2026-12-22: two entries at the end of NATIVE_OBJECT_STATICS and their place in the selector filter (#8507). The
# catalog is the list itself; there is nothing to split.
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8507 -- Object.values and Object.entries on the Prepared path

## Problem

Both statics (ES2017, §20.1.2.5 and §20.1.2.23) are missing from the realm's native ones (`NATIVE_OBJECT_STATICS`). On
main b8631823f1 every call ends in a run-time trap: `Object.values(o).join()`, `Object.entries(o).length` and
`for (const [k, v] of Object.entries(o))` with "call of a different builtin through a method value",
`Object.entries(o).map(f)` without any name (#8501).

## Implementation Plan

- EnumerableOwnProperties (§7.3.23) is the walk #8370 writes once for a spread, an object rest and `Object.assign`: the
  keys once, then per key its own descriptor and, where that is enumerable, its value. The two statics are that walk
  with one more store, the append to a new array (`appendAt`), so they live in `dynamic-copy-properties.ts`.
- The walk takes the list of keys as a parameter, since these two read string keys only.
- `entries` makes each pair with `arrayOfValues`, the array of a literal.
- A string needs no String object: its enumerable own keys are its indices, so the list walks its code units
  (`forEachCodeUnit`). A spread, an object rest and `Object.assign` use the same arm in place of their String object and
  of their abort in a program without String objects.
- The source scan asks one question in both places that reserve the Array family (`listsOwnProperties`), in place of
  the comparison with `assign` in one of them.
- Quality criterion: no second walk, no realm body, no new selector position (the two rows keep theirs).
- Correctness: a getter that deletes, hides or adds a later key counts as in node; both call forms; no pass of the
  files that use the walk is lost.

## Result

Measured 2026-12-22 against the head of #8370's PR, b7aafbca57, which this branch builds on.

- The cases of `tests/issue-8507.test.ts` agree with node; five more check the abort for a typed array.
- 194 test262 files (the directories of `Object.keys`, `assign`, `fromEntries`, `entries` and `values`, and every other
  file that names `Object.values` or `Object.entries`), real harness: 92 pass before, 119 after. 27 gain the pass, none
  loses it. `staging/sm/object/entries.js` changes from a timeout to a compile error ("closure capture closure needs
  its actual native carrier"). Run before the review's changes (the arm for strings, the abort for typed arrays); the two `primitive-strings.js` files passed already, as
  the harness brings String objects.
- Of the 41 files in the two directories 34 pass. The other seven: `observable-operations.js` (2) call a Proxy;
  `tamper-with-global-object.js` (2) assign to the global `Function`; `tamper-with-object-keys.js` (2) trap without a
  name; `values/order-after-define-property.js` sets through a Proxy without a `set` trap.
- Bytes, unoptimised, twelve programs: `Object.keys`, `sort`, `Reflect.ownKeys`, a class and an object rest keep theirs
  exactly. A spread and `Object.assign` of object literals lose 6 bytes. A walk whose source may be a string grows by
  its arm: 332 bytes for the spread of a parameter, 359 for a spread with Symbol keys. `var f = Object.assign` grows by
  2.7 KB (150,505 to 153,218) without naming the new statics: a method value takes any argument, so the arm and the
  Array family it reads through come with it.

### Not covered

- Every Proxy aborts, with or without traps ("call of a Proxy"), as in `Object.assign` (#8370).
- A typed array aborts, without a name since the merge with main (below), here and in `Object.keys`, a spread and
  `Object.assign`: the realm lists none of its keys (#8174).
- `Array`, `Date`, `String`, `Number`, `Object.prototype` and `Function.prototype` as the argument abort, some without a
  name, although `Object.keys` answers right for them. The walk reads the full key list, which those objects hold in
  part; an enumerable list would need a contract of its own, and the prototypes stop once more in the guard of their own
  descriptors.

### Merge with main, 2026-12-23

- **Typed arrays:** main now stops a list of their own keys in the kernel (#8644), for every own-key contract these
  statics use. The guard this branch had added in `ownKeyList` is gone, and that file is main's again. The abort has no
  name of its own any more; `Object.getOwnPropertySymbols` of a typed array answers, which the guard would have stopped.
- **Strings:** main's `Object.keys` reads a string through a String object (#8399). The walk of `Object.entries`,
  `Object.values`, a spread, an object rest and `Object.assign` still reads the code units and needs none.
- **A program that assigns to `Object.values` or `Object.entries` on the global now aborts** (`Object.values = f`), as for
  every static the realm holds fixed. On main it ran, since the statics were not native. A write through another name
  (`var O = Object; O.values = f`) answers as in node. A guarded polyfill (`if (!Object.values) { … }`, also with
  `typeof`) runs and uses the built-in; `Object.values = Object.values || f` aborts, although it writes the same value, as
  `Object.keys = Object.keys || f` does on main (#8736).
- **Older tests corrected:** the rows of `issue-7574-object-value` and `issue-7350-slice1-expando-escape` that asked
  `Object.values` for a static the realm lacks. Two rows of the second file were outdated on main: a write of
  `Math.abs` answers as in node, and a destructuring target refuses with the name of `Number.isNaN`.
