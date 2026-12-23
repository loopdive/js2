---
id: 8662
title: "Prepared IR path: a second realm (`$262.createRealm`) as a second set of the realm's intrinsics"
status: ready
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: xl
feasibility: hard
reasoning_effort: high
task_type: implementation
area: ir, runtime
goal: ir-full-coverage
sprint: current
parent: 4274
related: [4274, 6657, 4634, 8551, 8602]
---

# A second realm on the Prepared path

Plan only. Session E agreed to the design on 2026-12-23; the iterator chain (#8416 to #8543) comes first.

## Problem

`$262.createRealm()` answers an object that forwards the running realm's own built-ins, plus error constructors that are
plain functions (`scripts/test262-fyi-runtime.js`). A test about two realms can therefore only pass by accident.

284 test262 files call it (2026-12-22, text search): 195 outside `staging` (78) and `intl402` (11).

| Edition | Files | | Edition | Files |
| --- | --- | --- | --- | --- |
| ES5 | 1 | | ES2022 | 11 |
| ES2015 | 129 | | ES2023 | 3 |
| ES2017 | 5 | | ES2024 | 13 |
| ES2018 | 5 | | ES2025 | 2 |
| ES2020 | 9 | | ES2026 | 2 |
| ES2021 | 3 | | ES2027 | 12 |

ES2016 has none. What the 195 test, sorted by file name and text, so an estimate and not a yield:

| Files | Subject |
| --- | --- |
| 70 | an object takes its prototype from the realm of `new.target` |
| 53 | species, `instanceof`, brands, errors and intrinsics of the other realm |
| 36 | a Proxy operation throws the error of the right realm |
| 20 | well-known Symbols and the Symbol registry are shared |
| 16 | source evaluated in the other realm |

69 of the files make a function with `new other.Function(…)`; 64 of them with no arguments, which needs no source text.

## What two earlier issues say

- #4274 wants a realm carrier in the IR and runtime. It predates the native realm. This issue is its implementation plan.
- #6657 closed six files as won't-fix for standalone. Its second reason, that no run-time operation can make a second
  set of intrinsics, does not hold on this path (next section). Its third, that a second module instance has other type
  identities, does not matter: the plan uses one instance. Its first is a fact: the hook is the embedder's. The runner
  provides such hooks already (`__js2wasm_detach_array_buffer`).

## Why it is feasible now

Read off the emitted module of two programs (main `692079df`, 48 kB and 145 kB):

- All state of the realm is in globals of one name space, `native-realm:builtins:*`: the root, `Function.prototype`,
  `%ThrowTypeError%` and one global per held intrinsic.
- One function, `initialize`, fills them, guarded by a state global. It makes fresh objects each time it runs.
- Every built-in function object has a `[[Realm]]` field, which today always holds the one realm.
- What realms share by the specification (Symbols, the registry, strings) is in other globals already.

## Implementation Plan

1. **Realm record.** A struct with one field per global of the name space, made only where the program can create a
   realm. `save(record)` and `enter(record)` copy between globals and record. Creating a realm: save, clear the state,
   run `initialize`, save the new record, enter the old one. The built-in function's `[[Realm]]` refers to the record.
   Every existing body keeps reading globals, so no body gets a realm parameter.
2. **Host entry.** `__js2wasm_create_realm()`, recognised where `DETACH_ARRAY_BUFFER_ENTRY` is, answers the new realm's
   global object. The runner's file calls it and keeps today's object where the entry is missing (the legacy pipeline).
   It is an embedder's hook under its own name; nothing recognises a test or `$262`.
3. **Switch at the dispatcher's built-in arm.** A call or construct of a built-in whose `[[Realm]]` is not the current
   one enters that realm and restores the caller's, also when the callee throws. A program function called meanwhile (a
   callback, a trap, a getter) enters its own realm in the same way, in the method dispatcher. The switch is only emitted
   where the module can create a second realm, so an ordinary call costs nothing.
4. **Recognising a foreign built-in.** `match` compares with the current realm's global; `bag`, `getPrototypeOf` and
   `initialName` ask it. It has to accept a built-in by its own id and realm.
5. **`new.target`.** GetFunctionRealm (§7.3.24) as one helper: the `[[Realm]]` field, through bound functions and
   proxies; the TypeError for a revoked proxy. GetPrototypeFromConstructor reads its fallback from that record.
6. **Rules that name the realm.** ArraySpeciesCreate step 5.b (a foreign `Array` counts as none), the template object
   cache, the error of a Proxy operation.
7. **`new other.Function()`** without arguments or with an empty body text: an empty function of the other realm.

Each number is a PR of its own, 1 and 2 together. Outside: source evaluated in the other realm (25 files use `eval` or
`evalScript` of it), which needs the evaluator on this path first.

New code: `src/runtime/contracts/realm-record.ts` (the row), `src/backend/wasmgc/resources/native-realm-records.ts`
(save, enter, create), `src/ir/program/dynamic-function-realm.ts` (GetFunctionRealm and the fallback prototype).

### Order

The two ES2026 files come first:

| File | Needs |
| --- | --- |
| `built-ins/Error/isError/errors-other-realm.js` | 1 to 4 |
| `built-ins/Error/isError/non-error-objects-other-realm.js` | 1 to 4, and 7 for `new other.Function('')` |

Both also need `Error.isError` (Session E). After them the steps go by measured yield.

### Which calls bypass the dispatcher

Many built-ins are not called at all: the call site compares the callee with an intrinsic (`identityTest` in
`dynamic-builtin-methods.ts`) and runs its algorithm in place. The chains (`builtinMethodChain`) of ordinary calls and
constructs stand in

- `dynamic-prototype-methods.ts`, `builtin-method-algorithms.ts` and `dynamic-held-constructors.ts` (calls),
- `constructChain` in `dynamic-function-operations.ts` (constructs),
- `ordinary-to-primitive.ts`, `dynamic-iterator-protocol.ts`, `dynamic-for-of.ts`, `dynamic-array-join.ts`,
  `dynamic-json-stringify.ts` and `dynamic-regexp-test.ts` (protocol steps).

They need no switch. They compare with the current realm's intrinsic, which a foreign built-in is not, so its call falls
through to the last arm: `callbackCall` and the method dispatcher, whose built-in arm calls the installed caller
(`realm-builtin-caller.ts`, `dynamic-builtin-call.ts`). After the switch that caller's own chain matches. Two last arms
have to be checked one by one: `constructChain`'s, and the abort of `callbackCall` in a program without functions.

Direct calls of program functions are emitted for calls in the program's text. That text runs in its own realm, also
when a foreign built-in called it, because the dispatcher switched back. They need nothing.

### Which facts assume one realm

- **Guards of objects the realm holds in part** (`unlessUnheldOwnKey` in `own-property-guards.ts`, the walks in
  `functionChainAnswer` and `heritageWalkTest`): they recognise `Object.prototype`, `Function.prototype` or `%Error%` by
  comparison with the current realm's. The other realm's object passes unseen, and an unheld key would silently read as
  absent. The largest risk of the plan: each such guard has to cover both realms before step 2 is released.
- **`match`** in `builtin-function-bodies.ts` and the bodies that ask it (`bag`, `getPrototypeOf`, `initialName`,
  `arity`): step 4.
- **Held keys.** `source-plain-objects.ts` finds the built-ins a program uses by global name (`realmObjectOf`). A read
  `other.Array` has to hold `%Array%` as `globalThis.Array` does (PR 8599).
- **Folded reads** in `from-ast.ts` ask for an unshadowed identifier (`isUnshadowedGlobalExpression`). `other.Array` is
  a member read and does not fold.
- **"Is the default still in place" tests** (species, iterator methods, `exec`) compare with the current realm's
  intrinsic. A foreign one counts as changed and takes the general path, which is right; only step 6 differs.

### What makes a module able to create a realm

The runner's file is part of every test, so its `createRealm` stands in every program. The demand has to come from a
call that can be reached, not from the name. Decided first, before the rest of step 1, by comparing the bytes of about
50 ordinary test262 files with and without the changed runner file. If reachability cannot be told, the design goes back
to review.

### Before (2026-12-23, main `85432353`)

195 files that name `createRealm` outside `staging` and `intl402`, `TEST262_COMPILER_PATH=ir`, standalone: none passes.

| Edition | Files |
| --- | --- |
| ES5 | 1 |
| ES2015 | 129 |
| ES2017, ES2018 | 5, 5 |
| ES2020, ES2021 | 9, 3 |
| ES2022, ES2023 | 11, 3 |
| ES2024, ES2025 | 13, 2 |
| ES2026, ES2027 | 2, 12 |

165 stop at a member of the global object that the realm does not model, 10 ran into the 10 s limit on a busy machine, 5
throw a value the module has no tag for, 15 stop for other reasons, mostly at compile time (`WeakRef`,
`SuppressedError`, `SharedArrayBuffer` not in scope).

### Acceptance criteria

- Two realms: distinct intrinsics, stable on repeated reads, shared Symbols and registry. No alias of the running
  realm's objects stands in for the other's.
- Output of programs that cannot reach the host entry is byte-identical.
- The 195 files are run before and after each step; none is lost, except a file that passes today by accident, which is
  named.
- Code quality: no realm parameter in built-in bodies, one switch in the dispatcher, one GetFunctionRealm.

## Overlap

- PR 8584 (Session F, callable proxies) and its IsConstructor of a proxy change the same dispatcher; step 3 and 5 come
  after it.
- PR 8599 (`globalThis[name]`) comes before step 2.
- ES2015 is Session B's: 129 of the 195 files.
