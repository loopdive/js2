---
id: 8593
title: "Prepared: Reflect.construct of a built-in constructor with another newTarget"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: ir
language_feature: reflect-construct
es_edition: ES2015
goal: ir-full-coverage
depends_on: [8365, 8441]
related: [7978, 7979, 8167, 8540]
assignee: "ttraenkler/session-f"
---

# #8593 — `Reflect.construct(ArrayBuffer, args, newTarget)`

## Problem

`Reflect.construct` of a built-in target stops the program ("Reflect.construct of a built-in target"), except of a
TypedArray constructor, which #7978 gave a path of its own. In test262, 58 files construct a built-in with a third
argument (`Reflect.construct(X, …, …)` in `built-ins/` and `language/`, without the `is-a-constructor` files). On the
branches of #8441 and #8365 merged (72401081, 2026-12-22) **none passes**; 28 of them build the newTarget in a second
realm.

#8441 (`class extends` of a built-in) already runs each family's construction and links its object to another
prototype, but takes that prototype from an object the derived constructor made before.

## Implementation Plan

1. **One module for both**: `dynamic-builtin-super.ts` becomes `dynamic-builtin-construction.ts`, the [[Construct]] of a
   built-in with a newTarget of its own. What differs between `super(…)` and `Reflect.construct` is where newTarget's
   prototype is found, one operand of the shared `constructed`.
2. **The step of the read**: `prototype` of a `Reflect.construct`'s newTarget may be an accessor, so when it is read can
   be observed. Array, the Errors: before everything. The wrappers and Date: after the arguments' conversions. The
   buffers, a TypedArray, a collection and a Promise read it between two steps of their own: `Allocation` is what a
   construction writes around its allocation, passed to those four families by `dynamicRealmConstruction`. It replaces
   the collection's `link` parameter and the TypedArray's own `newTarget` parameter. DataView checks its buffer again after
   the read, which may detach it (§25.3.2.1 step 11).
3. **Which built-ins**: `builtinHeritages` becomes `newTargetConstructors`, which also holds the targets the source
   spells in `Reflect.construct(X, …)`. A call that spells its target tests only that one; a call through a value tests
   all of them. A built-in that arrives only through a variable stays the named abort. Other programs do not change.
4. `reflectConstruct` takes what constructs a built-in as an operand, after its IsConstructor checks, its argument list
   and a bound target's unwrapping. `withTypedArrayTarget`, which repeated the first two, goes away.

**Code quality.** No construction is written twice, no new module, no new realm contract or instruction kind; one test
finds a TypedArray constructor for `new` through a value and for `Reflect.construct`.

**Correctness.** Node agreement on the order of every read and conversion per family (except a TypedArray's length, which
V8 converts after the read and §23.2.5.1 before it: tested without node), on the fallback to the built-in's
own prototype and on the TypeErrors (`tests/issue-8593-prepared-construct-builtin-with-new-target.test.ts`); no pass lost
in the files that use `Reflect.construct`, extend a built-in or test the buffers.

## Not in scope

- RegExp: newTarget's `prototype` is read between two reads of the pattern, and its construction refuses a program that
  names `Symbol`. It stays the named abort.
- `Function` and `Proxy` as a target (dynamic code; no `prototype`).
- A newTarget that is a Proxy is taken for no constructor, as before; one whose `prototype` is a function or another
  exotic object is a named abort.
- A second realm's newTarget (`$262.createRealm`), and `maxByteLength` (resizable buffers).

## Result (2026-12-22, base 72401081, standalone, `TEST262_COMPILER_PATH=ir`)

| Files | Before | After |
| --- | --- | --- |
| the 58 of the problem | 0 pass | 20 pass |
| 1,241 with `Reflect.construct`, a built-in heritage or the buffers | 694 pass | 718 pass, none lost |

Two of the 24 gains in the second row were timeouts of the loaded machine on the base. After the review's fixes 299
of these files ran again, none lost; 10 of the 42 that had timed out before and after then passed, which counts for
neither column. What the 38 others wait for:

| Files | Reason |
| --- | --- |
| 27 `proto-from-ctor-realm*` | a second realm (`$262.createRealm`) |
| 6 (`options-maxbytelength-compared…` ×2, DataView `custom-proto-access-resizes-buffer…` ×4) | resizable buffers (#8571) |
| 3 `SuppressedError` | the constructor (#8459, PR 8487) |
| `AggregateError/newtarget-proto-fallback` | the text of `Function(…)` |
| `AggregateError/newtarget-proto-custom` | a newTarget that is a Proxy |

On the queue train (2026-12-23, base e9ab6587) the 1,241 files again: 724 → 750 pass, none lost. `WeakRef` and
`FinalizationRegistry`, new with the train, read newTarget's `prototype` after their argument checks.

**Review.** A reviewer without the author's conclusion found no wrong step order. Fixed: a test that took V8's order for a
TypedArray's length (§23.2.5.1 differs); `Object`'s construction in every program with a `Reflect.construct` (13.5 KB in
`Reflect.construct(function () {}, [], N)`; the arm is now written only where the program names `Object`); a prototype
test on every RegExp in a program with `Reflect.construct(RegExp, …)`; the missing test of DataView's second check; two
styles of the default allocation. Kept: `dynamicRealmConstruction` takes an `allocate` that seven families do not use,
because their whole construction precedes or follows the read and the caller writes it around them; its comment says so.

**With main b3cc71b1 (2026-12-23).** #8652's `constructList` takes this issue's `builtin` arm; #8822's shared
`super(…)` of a built-in asks `newTargetConstructors`; #8211's check of a RegExp's prototype asks it too.
