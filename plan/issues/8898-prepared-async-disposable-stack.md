---
id: 8898
title: "AsyncDisposableStack and early reads of a resource's name on the Prepared path"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: medium
horizon: s
feasibility: medium
task_type: feature
area: ir
language_feature: explicit-resource-management
goal: ir-full-coverage
parent: 8896
sprint: current
depends_on: [8973, 8565, 8477]
related: [8591, 8415, 8760, 3231]
assignee: "ttraenkler/legacy-migration-using"
loc-budget-allow:
  # 2026-12-24 (#8898): the second stack's rows, beside the first's, and its selectors, appended to the one list.
  - src/runtime/contracts/native-realm-catalog.ts
---

# AsyncDisposableStack and early reads of a resource's name

`await using` is #8973. This issue is what explicit resource management still lacked with it: the constructor
`AsyncDisposableStack`, a `using` in a class static block, and a resource's name that code reads before the declaration.

## Implementation Plan

### Measurement

76 files pass on the ordinary pipeline and failed on the IR path in CI at `cbb0964c`. With #8973 (`dac317ddc3`) and main
`d85e64513b` (2026-12-24), 23 of them pass. The other 53:

| Files | Stop |
| ---: | --- |
| 33 | the name `AsyncDisposableStack` is unbound |
| 18 | a use of a `using` or `await using` name before its declaration: `identifier "x" is not in scope` |
| 1 | a `using` in a class static block |
| 1 | `String.prototype.normalize` called through a value, not this issue |

`src/codegen/` has no async disposal to move: `disposable-runtime.ts` (#3231) is the synchronous stack, which #8565 rebuilt.

### Target structure

- `src/shared/contracts/disposable-stacks.ts` describes both constructors with one table. The catalog, the realm's families,
  the storage and `dynamic-disposable-stacks.ts` read it: `use`, `defer`, `adopt` and `move` are one algorithm each.
- `src/ir/program/dynamic-dispose.ts`: a capability's resources are those of #8973. AddDisposableResource has one shape for
  both hints, and a scope and a stack add with the same functions.
- `src/ir/async/async-disposal.ts`: `disposeAsync` is a coroutine the program holds once, as `Array.fromAsync`'s (#8415). It
  runs `disposingAsync` with an empty scope, so there is no second DisposeResources that awaits. `adopt`'s value makes a
  resource with an argument, so the frame passes a resource's arguments.
- `src/ir/functions/entry-lexicals.ts`, `src/ir/bindings/block-shadowing.ts`: the entry step of #8477 asked for `let` and
  `const`; it takes every lexical declaration.
- A static block's statements are a statement list as any other: only the refusal goes.

### Acceptance

- Order, the number of awaits and the errors agree with node 24, which has the constructor.
- No second copy of a method or of the disposal loop.
- Programs without these features keep their bytes; no file that must stay loses its pass.

## Result

One run of #8973 with main and one of this change on top, 2026-12-24, the IR lane, standalone:

| List | #8973 | this |
| --- | ---: | ---: |
| 76 files of the gap | 23 | 75 |
| `language/statements/await-using/**` (98) | 81 | 90 |
| `language/statements/for-of/head-await-using-*` (5) | 5 | 5 |
| 70 of the 120 files that must stay | 70 | 70 |

Over all 252 files of the run, 52 more pass and none is lost. The 805 programs of `scripts/prepared-byte-identity.mts` keep
their bytes. A program that holds `DisposableStack.prototype.disposed` changes: the getter tests its receiver's brand too,
since both stacks have the same storage.

The refusals of a shadowing name that `tests/issue-8591.test.ts` expected are answers now, except in a loop head, where
`const` is refused too.

What is left:

- `String/prototype/normalize/return-normalized-string-using-default-parameter.js`, which has nothing to do with `using`.
- A `using` or `await using` at a module's top level itself, an imported module that awaits, a `for` head that hides a name
  of the same function, and `eval` of an `await using` text: refused by name, as before.
- Two aborts that main has too: `Reflect.ownKeys` of a stack's constructor or prototype, whose rows are not whole; and
  `instanceof` in a program that has an async function and names `Reflect.ownKeys`, which finds
  `Function.prototype[Symbol.hasInstance]` in the whole row and cannot call it.
- A block name that shadows an outer one and is initialised by an object literal with a method
  (`{ using x = { [Symbol.dispose]() {} }; }` inside `let x`), and `new` of a stack constructor held in a variable, abort
  on the base commit too.

**Fresh-context review of 543bfb0024:** no wrong answer, and nothing the base compiles is refused. Fixed: every `await
using` scope had paid for an argument list only `adopt` needs, so scopes call the disposer directly again; the start of a
built-in's coroutine is one helper (`startSharedCoroutine`); a stack's methods derive from its rows, a missing algorithm is
a type error again, and the contract that creates a stack stands in `DISPOSABLE_STACKS` alone. Kept: `disposeAsync` is
named where its bad receiver rejects, because it is the only method that answers a promise.
