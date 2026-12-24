---
id: 8565
title: "DisposableStack on the Prepared path"
status: done
completed: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: medium
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
depends_on: [8459]
related: [3231, 1433, 7933, 8071]
assignee: "ttraenkler/explicit-resource-management"
loc-budget-allow:
  # 2026-12-22, #8565: the catalog names each family's rows, members, brand and selectors in its own tables, and the
  # source objects spread each family's storage rows; the names, lengths and bodies are in the family's own modules.
  - src/runtime/contracts/native-realm-catalog.ts
  - src/backend/wasmgc/resources/native-source-objects.ts
---

# DisposableStack

`DisposableStack` is the synchronous half of the explicit resource management proposal's library: an object that
collects resources and disposes them in reverse order. The realm does not have it, so a program that spells the name
does not compile.

## Implementation Plan

### Measurement

Standalone, `TEST262_COMPILER_PATH=ir`, full run of 2026-12-22 on main `e5731fa4c2`: none of the 93 files of
`built-ins/DisposableStack` passes. 48 stop at the name, 39 at `new` of an unknown class, 2 at `class MyError extends
Error` (#8167), 1 at `class extends DisposableStack`, 3 fail at run time.

### Target structure

A stack is a realm object with two private slots, the specification's own: [[DisposableState]] and
[[DisposeCapability]]. The capability is a record of its own, which `move` hands to the new stack; its resources are a
list linked from the last one, `null` when empty. A resource is an
argument vector `[method, this, previous, ...arguments]`, which `use`, `defer` and `adopt` all fill, so disposal is
one loop without a case per kind.

- `src/shared/contracts/disposable-stacks.ts`: the one table of names, lengths and ids, read by the catalog and the IR.
- `src/runtime/contracts/native-realm-catalog.ts`: the family through `familyRows`; `withSymbolKeys` gains
  `@@dispose`, whose value is the function object of `dispose`. Selectors are appended.
- `src/runtime/wasmgc/values/realm-disposable-bodies.ts`, `src/backend/wasmgc/resources/native-realm-disposables.ts`:
  the carrier, its contracts and the `disposed` getter, in the shape of the iterator objects.
- `src/ir/program/dynamic-dispose.ts`: the resource list, AddDisposableResource and DisposeResources, with the errors
  chained into a SuppressedError. Nothing in it knows about stacks: a `using` declaration (the next issue) asks the
  same functions.
- `src/ir/program/dynamic-disposable-stacks.ts`: the constructor and the five methods.
- `src/ir/program/dynamic-error-constructors.ts`: `suppressedError` beside `aggregateError`, over the definition of the
  two own properties the constructor uses.

### Acceptance criteria

- Constructor, `use`, `adopt`, `defer`, `move`, `dispose`, `disposed`, `@@toStringTag` as specified; `@@dispose` is the
  same function object as `dispose`.
- A stack is a resource of another stack.
- Quality: one disposal loop for the three kinds of resource; no second reading of `@@dispose`.
- Programs that do not name `DisposableStack` keep their bytes.

### Not covered

- `$262.createRealm` keeps the refusal of a second realm.
- `%IteratorPrototype%[@@dispose]` is not held: a read that reaches it is a named run-time abort.
- `if (!globalThis.DisposableStack)` is a named abort now, where main answered as if the class were missing: the read of
  a held global through the global object is #8679.
- A callable proxy as a disposer is a TypeError, as it is on main for `[1, 2].map(proxy)`, `new Promise(proxy)` and
  `Map.prototype.forEach(proxy)`. PR 8551 brings the shared test for callable values that knows proxies.

## Result

2026-12-23, `TEST262_COMPILER_PATH=ir` code path (`scripts/ir-census/prepared-census.mts --harness real`), target
standalone, before: the full run of 2026-12-22 on main `e5731fa4c2`; after: this branch with main `0077f74c1a`.

| Files | Before | After |
| --- | --- | --- |
| 93 of `built-ins/DisposableStack` | 0 pass | 82 pass |
| 22 of `built-ins/SuppressedError` | 17 pass (#8459's branch) | 17 pass |
| 51 control files (Map, WeakSet, Promise.any, object tags, Symbol, Proxy, for-of, AggregateError, yield) | 51 pass | 51 pass |

The other 11: five construct an `AsyncDisposableStack`, three call `Reflect.construct` on a built-in with a new target,
one asks for a second realm, one reads the descriptor from the global object, one uses `deepEqual.js`, which stops at a
named abort. A class can extend `DisposableStack` (`dynamic-builtin-super.ts`, #8441).

Two gaps in shared code were in the way:

- A Script's `var stack` is a property of the global object, and reading it was refused as V8's `error.stack`. The global
  object is no error, so its read now goes the ordinary way.
- The kernel left out a catalog property whose symbol its table of seeded symbols lacks, without a word. `Symbol.dispose`
  is in the table now.

The message of a SuppressedError made by a disposal is V8's; the specification leaves it open.

The brand bit `0x20000000` is free on main, but the open PRs 8439, 8440 and 8543 use it too. If one of them lands
first, the stack takes another bit, or number 15 once PR 8598 numbers the brands.

One answer differs from V8: a `Symbol.dispose` getter that calls `move()` during `use`. The specification passes
AddDisposableResource the stack's capability before it reads the method, and `move` hands that record on, so the
resource belongs to the new stack. Node 25 loses it.
