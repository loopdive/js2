---
id: 9603
title: "Prepared IR path: the enumerable own keys of the global object (Object.keys, Object.defineProperties, Object.create)"
status: done
assignee: ttraenkler/gok
created: 2026-12-25
updated: 2026-12-26
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: globals
goal: spec-completeness
sprint: current
related: [8045, 8414, 8718, 9011]
# 2026-12-26: the plan's one new argument (whether the program enumerates the global object) makes the call of
# globalKeyPlans span five lines instead of four. programDynamicContracts is a flat list of contract fields; splitting
# it is a change of its own, not this fix's.
func-budget-allow:
  - src/ir/dynamic/source-dynamic-contracts.ts::programDynamicContracts
---

# #9603 — the enumerable own keys of the global object

## Problem

`Object.keys(this)`, `Object.defineProperties(o, this)` and `Object.create(p, this)` stop at the run-time abort
`native-realm:builtins:unmodelled:%GlobalObject%` on the standalone Prepared path. They list the enumerable own keys
of the global object through the kernel's `ownKeys`, which refuses the global object: the realm does not store the
built-in globals or the keys a Script declares, so its storage does not know all the object's keys.

The two walks that list the global object's keys already avoid this. A for-in (#8045) and
`Object.getOwnPropertyNames` (#9011) read the object's key table (#8718): the declared keys, the realm's globals, then
the keys its storage holds beside them.

Also, `Object.getOwnPropertyNames(this)` listed a Symbol key stored on the global object (`this[s] = 1`). The global
branch of the own-key list body did not apply the string filter of the ordinary branch.

## Measurement (2026-12-25, main 42e7ee0bf, census `--harness real`)

The ES5 files that enumerate the global object (grep of the ES5 scope for `defineProperties(…, this)`,
`Object.keys(this)`, `getOwnPropertyNames(this)`, `for (… in this)`, `Object.create(…, this)`,
`isFrozen/isSealed(this)`): 22 files, 21 pass. The only failure is
`built-ins/Object/defineProperties/15.2.3.7-2-18.js`.

Probes on the same head (strict Prepared entry, script goal) abort for `Object.keys(this)`,
`Object.keys(globalThis)`, the global object reached through a parameter, `Object.defineProperties(o, this)` and
`Object.create({}, this)`. A for-in, `getOwnPropertyNames` and `isFrozen(this)` work.

## Implementation Plan

- **Runtime** (`src/runtime/wasmgc/values/own-key-walk-bodies.ts`):
  - `eachGlobalObjectName` becomes `eachGlobalObjectKey`, the one walk of the global object's keys, in creation order:
    the realm's globals the storage lacks, the stored keys the realm seeded (their creation number is below
    `GlobalObjectOperands.seeded`), the declared keys, then the stored keys the program created. With `word` it walks
    the enumerable keys only and leaves out the unstored realm globals, which are never enumerable.
  - The per-key body is an `OwnKeyBody` (`(known) => …`): a table key is a known string, enumerable where the walk asks,
    so no caller re-tests it.
  - `eachOwnOrGlobalKey` is `eachOwnKey`, but the global object by `eachGlobalObjectKey`. The own-key lists and
    ObjectDefineProperties share it; the attribute read that `eachOwnKey` inlined becomes the helper `ownAttributeWord`.
  - The for-in's `globalLevel` walks the global object through `eachGlobalObjectKey` too, and tests the object by
    `isHeldObject` as the other walks do: its second copy of the walk is gone.
- `buildOwnKeyListDefinition` (`realm-array-bodies.ts`) and `buildDescriptorsDefineDefinition`
  (`object-static-bodies.ts`) walk by `eachOwnOrGlobalKey`. The global branch of the own-key list also applies the
  string filter (the Symbol fix).
- **Backend wiring**:
  - `nativeOwnKeyWalkOperands` (`native-builtin-functions.ts`) is the one record of a walk's kernel operands (its key
    list, attribute read, stored-key list), for the own-key lists, the for-in and ObjectDefineProperties. Its
    `walksGlobalObject` says whether the walk reads the global object by its table.
  - The requirement flag `enumeratesGlobalObject` is set where the program uses `js.object.own-enumerable-names` or
    `js.object.descriptors-define` and the IR says it enumerates the global object. It reserves the kernel's
    `storedOwnKeys` and gives those two walks the global branch.
  - `GlobalObjectOperands.seeded` is the number of properties the realm seeds on the global object.
- **IR**:
  - `enumeratesGlobalObject` (`global-names-by-key.ts`): a call of `ENUMERATING_CALLS` (`Object.keys`,
    `Object.defineProperties`, `Object.create`, `JSON.stringify`) whose argument may be the global object (the
    `globalObjectTest` of `namesBesideGlobalObject`, a sloppy function's `this`, or a parameter where a call passes the
    object). The first own source's plan carries it (`IrModuleInitPlan.enumeratesGlobalObject`), and
    `globalObjectKeys` turns it into `GlobalObjectKeys.enumerated` and lists the realm's names.
  - `everyValueRead` reads the same table: the calls that read every value make each Script function reached, so
    its value is the global object's property.

Reuses:

- the key table (#8718), with `eachEnumerableGlobalKey`, `eachRealmGlobalKey`, `storedGlobalKeys` and
  `mayHaveUnstoredKey`;
- the rule list and the global-object test of `namesBesideGlobalObject` (#8897, #9132).

Removes the second dispatch on the global object, the for-in's copy of the walk, the duplicated attribute read and the
three copies of a walk's operand record.

**Acceptance criteria.**

- Correctness:
  - the target file and the probes pass;
  - the keys of the global object follow creation order in `Object.keys`, `getOwnPropertyNames` and a for-in;
  - the ES5 guard and the ES2015 guard lose 0 files against a clean main 42e7ee0bf;
  - the Prepared bytes of the proving programs do not change, nor do those of a program that does not enumerate the
    global object.
- Code quality:
  - one parameterised walk over the global object's keys serves `getOwnPropertyNames`, `Object.keys`,
    `defineProperties` and a for-in;
  - one dispatch, `eachOwnOrGlobalKey`, chooses between that walk and `eachOwnKey`;
  - one table of enumerating calls serves the trigger and the value reads;
  - no copy of the attribute read or of the operand record.

## Result

Measured 2026-12-26 with the census (`--harness real --jobs 2`, fresh output files); the base is a clean main,
42e7ee0bf (`/home/user/wt-es5n`).

| Measurement | Base | Branch |
| --- | --- | --- |
| Target list: 22 ES5 files that enumerate the global object | 21 pass | 22 pass |
| ES5 guard (`/home/user/lanes/w5/es5-guard.txt`, 1,474 files; base: the full ES5 census of the clean main) | 1,473 pass | 1,473 pass, 0 lost |
| ES2015 guard (600 files) | – | 591 pass, 0 lost |

- **Target list.** The file that now passes is `built-ins/Object/defineProperties/15.2.3.7-2-18.js`.
- **ES5 guard.** The one file that does not pass, `language/eval-code/indirect/global-env-rec-with.js`, also fails on
  clean main.
- **ES2015 guard.** The 9 files that do not pass fail on clean main too (rerun there on 2026-12-26).
- **Byte identity.** `scripts/prepared-byte-identity.mts` gives the same bytes for all 805 proving programs as the base.
  Programs that hold the global object but do not enumerate it keep their bytes too, for example
  `var g=this; var o={b:1,a:2}; Object.keys(o); g.Math===Math` and the same with `Object.defineProperties`,
  `Object.create` and `JSON.stringify` of an ordinary object (sha-256 identical to 42e7ee0bf).
- **Growth.** A program that walks the global object pays for the creation-order fix: a for-in over `this` 32,115 →
  32,337 bytes, `Object.getOwnPropertyNames(this)` 34,991 → 35,106 bytes.

Tests:

- `tests/issue-9603-global-object-enumerable-own-keys.test.ts` covers:
  - `Object.keys` (direct, through an alias and a parameter, and a sloppy function's `this`);
  - `Object.defineProperties` (values, and the TypeError) and `Object.create`;
  - `getOwnPropertyNames` without Symbols;
  - (review) the place of a built-in made enumerable in all three walks, a deleted and re-created built-in, and
    `JSON.stringify` of the object with a declared function.
- `issue-7609-a1-kernel-seal` changes the pinned `Object.defineProperties(o, this)` abort into an agreement with node.
- `issue-8897-prepared-global-object-keys` drops its `Object.keys(globalThis)` abort row.

These failures in related root test files also occur on clean main:

- the same 18 in `issue-7354-f0`;
- `issue-8551` (its worker runs out of memory on both heads);
- `issue-8718` (one kernel per program: the same 61 functions differ on both heads);
- `native-realm-extensibility-ownership` (1 test);
- `issue-7354-o5-for-in` (it does not load: "unresolved type index undefined").

## Review

A fresh-context review of 52e351552 found six points. Each is fixed here.

1. **Key order (bug).** `Object.defineProperty(this,'Math',{enumerable:true}); Object.keys(this)` gave `out,Math`;
   node gives `Math,out`. A built-in the realm stores, such as `Math`, `NaN` or `undefined`, was listed after the
   declared keys in `Object.keys`, `getOwnPropertyNames` and a for-in. The last two were already wrong on main.
   - Fix: `eachGlobalObjectKey` splits the stored keys by creation number. The realm seeds the global object's
     properties first, so a stored key whose number is below `GlobalObjectOperands.seeded` is a built-in and precedes
     the declared keys.
   - A deleted and re-created built-in gets a new number and follows them, as in node.
   - The probes `redefined_builtin_enum`, `gopn_redefined_math` and a for-in variant now agree with node.
2. **Size (perf).** A program that held the global object grew by about 1.2 kB once it called `Object.keys`,
   `Object.defineProperties` or a two-argument `Object.create` on any object.
   - Fix: the trigger is now the IR's `enumeratesGlobalObject`: a call whose argument may be the global object. It
     replaces the feature test in `native-realm.ts` and the two features added to `WALKS_GLOBAL_KEYS`, which is back
     to its main contents.
   - The reviewer's repro and its `defineProperties`, `create` and `JSON.stringify` variants keep the bytes of
     42e7ee0bf.
3. **Duplication.** The for-in's `globalLevel` now calls `eachGlobalObjectKey` with `word` instead of copying its walk.
   Every walk tests "is the global object" by `isHeldObject`.
4. **Operand assembly.** `nativeOwnKeyWalkOperands` (`native-builtin-functions.ts`) is the one record of a walk's
   kernel operands. The own-key lists, the for-in and ObjectDefineProperties use it, so the three
   `storedOwnKeys` spreads are gone.
   - ObjectDefineProperties layers its `objectStaticOperands` over that record, as its descriptor body needs both.
5. **Nits.**
   - The `declared` constant and its wrong "writable" claim are gone, and so is `flags.writable`.
   - A declared key reaches the body as `known`, so neither the string test nor the enumerable test runs again for it
     (`OwnKeyBody`).
   - `GlobalObjectNameOperands` is now `GlobalObjectKeyOperands`.
   - `eachOwnOrGlobalKey` takes the first table-walk local and computes `tableWalkFrom` only in its global branch.
6. **Coverage.** `JSON.stringify` joins `ENUMERATING_CALLS`, which feeds both the trigger and `everyValueRead`. So
   `function f(){} JSON.stringify(this)` reaches `f` and agrees with node (`jsonFn`).

Not covered:

- `Object.values`, `Object.entries` and `Object.assign` of the global object still abort at the object's row (probes
  `values`, `entries`, `assign`). They walk by other rows.
- A parameter that takes the object reaches `everyValueRead`'s Script functions only by name: `mk(this)` with
  `Object.create(null, x)` still aborts (`create_via_param`), as on main.
- An array-index key on the global object (`this[1]=1`) still aborts the walk, as on main.
- `Object.keys(this)` with a computed read of a Script function's key (`this[k]`) still aborts.
- The trigger misses an argument that takes the object by another way than a name, a sloppy `this` or a parameter
  of a call that passes it, such as an object's property. That walk stops at the object's named row, as on main.
- `Reflect.ownKeys`, `Object.getOwnPropertySymbols` and the integrity operations still refuse the global object as a
  partial receiver.
- A realm library's keys (the harness's, created when it runs) follow the test's declared keys. In node they precede
  them. The same holds on main.
- Node's `vm` context lists a Script's functions after its vars, and a `var` over a built-in (`var Math=1`) as
  enumerable. The branch follows ECMA-262 (functions first, the built-in's attributes kept).
