---
id: 8370
title: "Object.assign on the Prepared path"
status: done
completed: 2026-12-22
created: 2026-12-21
updated: 2026-12-23
priority: medium
horizon: s
feasibility: medium
task_type: implementation
area: ir
language_feature: object-statics
goal: ir-full-coverage
sprint: current
related: [8334, 8355, 7354]
depends_on: [8334]
assignee: "ttraenkler/claude-object-assign"
# 2026-12-22: +2 lines, the "assign" entry of NATIVE_OBJECT_STATICS and the note why its selector stays where it was.
# The catalog is the list itself; there is nothing to split.
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
---

# Object.assign on the Prepared path

`Object.assign(target, ...sources)` (ES2015, §20.1.2.1) is not implemented on the Prepared whole-program path. The
catalog lists `%Object.assign%` but not as native (`NATIVE_OBJECT_STATICS`, `src/runtime/contracts/native-realm-catalog.ts`),
so the call goes through the function object and ends in the realm's built-in caller:
`call through a value of a built-in the realm cannot call`, a run-time trap.

## Implementation Plan

Measured before the change, 2026-12-21, origin/main a45100cc3f, IR path, standalone:

- Lock-free census (`scripts/ir-census/prepared-census.mts --harness real`) of the 38 files in
  `test/built-ins/Object/assign`: 5 pass, 33 fail.
- `all-nonpass.json` of the same day: the same 33, each with that trap. 40 test262 files mention `Object.assign`; the
  2 outside the directory are 1 passing file and 1 that fails earlier on `SuppressedError`.
- Open PRs: none names `Object.assign` (`gh pr list`, titles and branch names, 2026-12-21).

The operation is the walk CopyDataProperties does in #8334 (own keys once, per key the descriptor, then [[Get]]
where it is enumerable), with a throwing [[Set]] on the target in place of CreateDataProperty.

Design check (2026-12-22). A first version wrote the walk at the front end and recognised only the call form
`Object.assign(…)` where the member folds; 7 of the 38 files then still failed, because the program reads `Object` as
a value (`new Object()`) or uses a computed key, the fold is refused and the call goes through the function object.
That shape was wrong. The realm's other native functions are legalization algorithms (`src/ir/program/`), reached by
the direct call and by the realm's built-in caller alike, and that layer already has loops
(`dynamic-index-loop.ts`), member access (`computedMemberAccess`, what Reflect.get and Reflect.set run) and the
argument vector of a call through a value (`forEachArgument`). So `Object.assign` is one such algorithm, and the walk
moves there for both operations. #8355 is not needed first.

Where the change lives:

- `src/ir/program/dynamic-copy-properties.ts` (new): `copyOwnEnumerable(b, instr, source, excluded, store)`, the one
  walk; `dynamicCopyDataProperties` (the helper of a spread and an object rest: define as the store) and
  `objectAssign` (ToObject of the target, then each source with a throwing [[Set]] as the store; the sources are the
  call's arguments or the caller vector's). `copySource` and `copySourceKeys` move here from
  `dynamic-object-statics.ts` and stop being helper symbols.
- `src/ir/objects/copy-data-properties.ts`: `emitCopyDataProperties` becomes one helper call
  (`COPY_DATA_PROPERTIES_HELPER(target, source, ...excluded)`). The front-end walk of #8334 is deleted, with
  `COPY_SOURCE_HELPER`, `COPY_SOURCE_KEYS_HELPER` and `emitCountingLoop` (its other user, `arrayRest`, is main's
  text again).
- `src/runtime/contracts/native-realm-catalog.ts`: `assign` joins `NATIVE_OBJECT_STATICS`; its selector stays where its catalog row had it.
- `src/ir/program/dynamic-object-statics.ts`: `objectStatic` answers `assign` with `objectAssign`;
  `objectStaticTest` takes the call, so the caller vector reaches it; `readsEveryArgument` tells the front end to
  keep every argument (`tryLowerRealmStaticCall` drops those past a static's `length` otherwise).
- `src/ir/program/dynamic-object-constructors.ts`: `toObjectOrThrow`, the ToObject the `with` receiver already had,
  now also the target's.
- `src/ir/objects/source-plain-objects.ts`: a program with the call holds the Array family (the key list).

Acceptance:

- Correctness: the 38 files re-measured; the regression lists of #8334 keep every pass.
- Code quality: one walk with two stores, one implementation of `Object.assign` for both call forms; no realm body,
  no host import; the front end holds no copy loop.

## Result

2026-12-22, branch on #8334's head fc4f85da6d, lock-free census of `test/built-ins/Object/assign`: 32 of 38 pass
(5 on main a45100cc3f). The 6 that remain:

| Files | Cause |
| --- | --- |
| 5 | A proxy source or target whose `ownKeys` trap must run: `call of a Proxy` (the realm has no `ownKeys` trap; the same gap as in #8334) |
| 1 | A Symbol target: `no ToObject carrier for a symbol` (Symbol wrapper objects are not implemented) |

A typed-array source is the run-time abort of its own-key list (`js.object.own-keys` does not list a TypedArray's
elements; #8334 made that an abort instead of an empty list). Tested for both call forms.

Regression lists, official runner (`scripts/run-test262-vitest.sh`, runs `20261222-012608` and, for 6 files that hit
the compile timeout under load, a second run): the 261 object rest/spread files 252 pass as on #8334's head; the 852
files that pass on main 851 (the same `built-ins/Proxy/revocable/name.js` timeout as on #8334's head; it passes in
the census); the 205 computed-key files 136 as before; `built-ins/Object/assign` 32 of 38. No file that passed on
#8334's head stopped passing; nothing outside these 1320 files was run.

### Review, 2026-12-22

- **Selector order.** The first version put `%Object.assign%` into the middle of `NATIVE_INTRINSIC_SELECTORS`; 265 of
  522 selectors moved and every program changed bytes. Fixed; `tests/native-intrinsic-selector-order.test.ts` pins the
  order for every later change of the list.
- **A program that replaces or deletes `Object.assign` now aborts** (`Object.assign = function () {…}`,
  `delete Object.assign`), as it does for every other native static (`NativeRealmIntrinsic.fixed`): the direct call reads
  no member. It ran on main, where the function was not native. A guarded polyfill
  (`if (typeof Object.assign !== "function")`) and `Object.defineProperty(Object, "assign", …)` still run.
- **Size** (the reviewer's figures, bytes): a spread gets smaller (one 92,449 to 89,816, eight 109,706 to 95,277). A
  program that only holds `Object.assign` as a value, such as the guarded polyfill, grows from 53,277 to 150,118,
  because the call through a value holds the whole walk. #8355 (one function per program) is the remedy.
- **Gap:** an `arguments` source in a program without a Symbol traps without a name (#8354), as for spread and rest.

### Merge with main, 2026-12-23

- `arrayRest` is main's `iterationArray` (its shared collector for a rest and a spread); the loop this branch had written
  out in its place is gone.
- The three operations of `Object.keys` and its siblings that main moved onto a String object (#8399) are main's;
  `Object.assign` keeps its own walk.
- `tests/native-intrinsic-selector-order.test.ts` pins the selectors up to the second `%Object%` only. New rows go after
  it, next to their family, which the first version's pin over the whole list forbade.
- `tests/issue-7354-m-refusals.test.ts`: its row expected `Object.assign` to be refused at compile time. Main had already
  turned that into a run-time abort of a static the realm cannot call; the row now asks it of `Object.fromEntries`.
