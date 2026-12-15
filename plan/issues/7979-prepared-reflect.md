---
id: 7979
title: "Prepared IR path: Reflect as a realm global over the realm's object operations (§28.1; ES2015 §26.1)"
status: done
assignee: ttraenkler/claude-ir-reflect
created: 2026-12-15
updated: 2026-12-15
completed: 2026-12-15
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7709, 7771, 7933, 7934, 7557, 7560]
---

# #7979 — Reflect on the Prepared path

## Problem

On the Prepared whole-program path (`TEST262_COMPILER_PATH=ir`, standalone) the identifier `Reflect` was not in scope.
Measured on main 68cde243 (ES2015 census sample `/home/user/lanes/s15.jsonl`, 1,200 files): `identifier "Reflect" is
not in scope` in 71 files. Most come from the harness: `isConstructor.js` calls `Reflect.construct(function(){}, [],
f)`, so every file including it fails even when its body never names Reflect.

## Implementation Plan

Measured yield before coding (main 68cde243, census `--harness real`, the measurement set below): 0 of 453 pass; 314
stop at `Reflect` (103 compile errors, 211 run-time aborts in the harness's `isConstructor`).

Target structure, each piece beside its siblings:

- `src/shared/contracts/reflect-methods.ts` (new, foundation): the one table of the 13 functions (`length`, the
  abstract operations, `native`) and the object's catalog row `REFLECT_OBJECT`, as `math-methods.ts` and
  `keyed-collections.ts` are for theirs. The catalog spreads the row; the IR reads the native list.
- `src/runtime/contracts/native-realm-catalog.ts`: Reflect joins Math, console and JSON in `plainObjectRows` (one
  line folds the four), so it gets the plain object's shape: an ordinary object whose functions are non-enumerable,
  writable, configurable data properties with `name` and `length`, and its own `@@toStringTag`.
- `src/ir/program/builtin-prototype-keys.ts`: `realmObject("Reflect", "reflect")` beside Math/console/JSON; the
  `isRealmCatalogKey` gate generalises #7933's collection rule to Reflect (a program that does not name Reflect has
  no Reflect in any chain, so `"get" in o` still misses for certain).
- `src/ir/program/dynamic-reflect.ts` (new, ir-program): the algorithms of the native functions, registered in
  `REALM_OBJECT_ALGORITHMS` like `JSON.parse` and the console's.
- `src/runtime/wasmgc/values/builtin-function-bodies.ts`: IsConstructor of a built-in. `js.object.is-constructor`
  reads a function bag's not-a-constructor bit, which only `init-function` set (source functions), so every built-in
  answered `true`. The realm's seed now sets it for each built-in the catalog does not mark `constructible`; the bit
  helpers (`markNotConstructor`, `isConstructorBit`) move here from `source-function-object-bodies.ts`, which uses
  them for source functions. `isConstructor(Math.sin)` is `false`, `isConstructor(Object)` `true`.

Reuse (no MOP logic is written twice):

- `objectStatic` (`dynamic-object-statics.ts`) answers `getOwnPropertyDescriptor`, `getPrototypeOf`,
  `isExtensible` once the target proved an object.
- `hasProperty`: `dynamicHasProperty` (the `in` operator) is split into its receiver check and the lookup
  (`hasProperty`), which `Reflect.has` calls on its target once that proved an object.
- `withArgumentList` / `callWithList`: Function.prototype.apply's CreateListFromArrayLike and Call are extracted
  from `apply` (`dynamic-function-methods.ts`); `apply` and `Reflect.apply` / `Reflect.construct` share them.
- `reflectConstruct`: `new`'s [[Construct]] (`dynamic-function-operations.ts`) is split into IsConstructor
  (`constructChain`, now over an arm), the function-kind test (`whereFunction`) and `ordinaryConstruct`, which takes
  the prototype off `newTarget`. `new`, a bound function's construct and Reflect.construct use the same three.
- `paddedArguments`: the `undefined` padding of `objectStaticTest`, now shared with the Reflect algorithms.

Refused by name (run-time abort), never answered wrong:

- `get`, `set`, `deleteProperty`, `ownKeys`, `setPrototypeOf`: function objects without an algorithm (the realm's
  "call through a value of a built-in the realm cannot call"). Next slice: `get`/`set`/`deleteProperty` through the
  member-access machinery (`dynamic-member-access.ts`), `ownKeys` with Symbol keys, `setPrototypeOf` with a realm
  [[SetPrototypeOf]].
- `Reflect.defineProperty` where [[DefineOwnProperty]] could answer `false` (a non-extensible target, an array, an
  own non-configurable property): the realm's define throws instead of answering `false`.
- `Reflect.construct` of a bound target or newTarget (the list is no site vector to splice), of a built-in target
  (the dispatcher would [[Call]] it), and, where the program observes new.target, a newTarget other than the target
  (the new.target protocol records the callee alone).

Acceptance:

- Correctness: `tests/issue-7979-prepared-reflect.test.ts` agrees with node on the object's shape and descriptors,
  `construct` (with `isConstructor`), `apply`, the queries and `defineProperty`, on the TypeErrors, and on `in`
  misses of Reflect-only names in a program without Reflect; the refusals above abort by name.
- No ES5 pass is lost (1,200-file sample `/home/user/lanes/s5.txt`).
- Code quality: one table of the 13 functions; no MOP operation re-implemented (each algorithm calls the helper the
  `Object` statics, `in`, `apply` or `new` use); no catalog growth beyond its budget; no new import cycle.

## Result

Census `scripts/ir-census/prepared-census.mts --harness real`, 2026-12-15. Base = main 68cde243 (clean worktree),
branch = this change. "Lost" = passes on base, not on the branch.

| Set | Files | Base | Branch | Lost |
| --- | --- | --- | --- | --- |
| every ES2015 file under `built-ins/Reflect/` | 153 | 0 | 92 | 0 |
| ES2015 files whose `includes` name a Reflect-using helper (`isConstructor.js`, `deepEqual.js`), evenly spaced | 300 | 0 | 172 | 0 |
| ES5 sample `/home/user/lanes/s5.txt` (base: `/home/user/lanes/s5.jsonl`) | 1,200 | 959 | 959 | 0 |

What remains in the Reflect directory (61 files): 44 call a function that is not native yet (`get`, `set`,
`deleteProperty`, `ownKeys`, `setPrototypeOf`), 12 need `Proxy`, the rest are single causes (one `defineProperty`
refusal, `arguments` past its length, the global object's descriptor). In the helper set the remaining 128 are other
families (`Date` call forms, typed arrays, `Promise`, `Intl`, `parseInt`).

Tests: `tests/issue-7979-prepared-reflect.test.ts` (8 cases, node agreement and the named aborts);
`tests/issue-3518-native-realm-requirements.test.ts` lists the native Reflect rows. Re-run green: issue-7933,
issue-7844, issue-7840. `issue-7560-apply` ("a sloppy callee given null as this") and `issue-7560-bind` ("new of a
bound function", "a sloppy target given undefined as its bound this") fail on base 68cde243 as well.

After the review fixes (second commit, same sets, `--jobs 2`): Reflect dir 92 / 153, helper set 172 / 300 (no file
changes its verdict against the first commit), ES5 sample 959 / 1,200 with 0 pass → not-pass against
`/home/user/lanes/s5.jsonl`.

## Adversarial review

A fresh-context review of the first commit (probe harness in the lane's `.tmp/review/`) found two blockers; the second
commit fixes or rebuts every finding. Both blockers have a node-agreement row in the test file ("review blocker: …").

| Finding | Resolution |
| --- | --- |
| 1. BLOCKER: `Reflect.defineProperty` on a function target traps ("illegal cast"): the array-brand test cast any object to `$Object` | Fixed: the brand test is `arrayBrandOfKind` (`builtin-method-algorithms.ts`, `Array.isArray`'s) in a kind chain over the target's kinds, so a function is never an array; the duplicate brand call is gone. |
| 2. BLOCKER: `Reflect.construct` called through a value (`var c = Reflect.construct; c(F, [4])`, `.call`, `.apply`) took the caller's read of an absent third argument as `newTarget: undefined` and threw | Fixed: through the caller (`argumentVector`), the argument count decides whether newTarget was passed, as `Math.min`/`max` read their count; an explicit `undefined` stays the TypeError. |
| 3. SHOULD-FIX: function-operation concerns in `ObjectStaticBuilders` (`nonConstructors` pass-through; `construct` rebuilt the operations' builders by overloading `objects`) | Fixed: `ObjectStaticBuilders` carries the one `functionOperations` (the builders `new` is written with, `FunctionOperationBuilders`), which `construct` passes to `reflectConstruct`; the pass-through and the rebuild are gone. |
| 4. SHOULD-FIX: `constructChain`'s identity ladder of non-constructors is mostly redundant now that the realm sets the not-a-constructor bit of every built-in the catalog does not mark constructible | Fixed (shrunk): with a dispatcher, the ladder holds only the held built-ins the catalog marks constructible (Symbol, BigInt: [[Construct]] throws), via `isCatalogConstructor`; the source test's bit answers the rest. Without a source function the ladder stays whole: no `is-constructor` test exists there. |
| 5. SHOULD-FIX: naming `Reflect` enabled the list loop's element read and the built-in caller | Fixed for the list read: it now needs `reflectLists` (the source reads `Reflect.apply`, `Reflect.construct`, or Reflect as a value). Rebutted for the caller: a call of a Reflect function no site answers (`get`, `set`, …) is the caller's named abort, and without the caller the program does not compile ("js.closure.call … has no Prepared intrinsic", probed), so `callsBuiltinsThroughValues` keeps the family. |
| 6. NIT: `GATED_CATALOG_KEYS` repeated the families | Fixed: derived from `GATED_INTRINSICS`. |
| 7. NIT: dead message argument in `has`'s HasProperty | Fixed: `dynamicHasProperty` is the `in` operator's receiver check, `hasProperty` the lookup alone. |
| 8. NIT: section numbers | Fixed: `has` §28.1.8, `preventExtensions` §28.1.11; title names ES2015's §26.1. |
| 9. NIT: comment lines over the width | Fixed. |
| 10. NIT: `REFLECT_ALGORITHMS` mixed structure (`kind: string`, inline lambdas, `!`) | Fixed: every entry is a named `Algorithm` or `Steps`, the arm takes a `CarrierKind`, no non-null assertions. |
