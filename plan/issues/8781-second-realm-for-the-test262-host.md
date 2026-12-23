---
id: 8781
title: "A second realm on standalone: `$262.createRealm` starts a second copy of the kernel"
status: in-progress
assignee: ttraenkler/claude-8781-second-realm
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: l
feasibility: hard
reasoning_effort: max
task_type: feature
area: ir
language_feature: cross-realm
goal: ir-full-coverage
sprint: current
parent: 7354
related: [4274, 6657, 8551, 8710, 8718, 8732]
---

# A second realm on standalone

## Problem

`$262.createRealm()` gives a test a second set of the built-in objects. The harness prelude (`scripts/test262-fyi-runtime.js`) has a
stand-in: an object that forwards the built-ins as `globalThis.<Name>` member reads, with only the seven Error constructors of its own.

Issue 4274 is the same subject for all backends, from before the Prepared path. This issue is the Prepared path on standalone only. Issue
6657 closed the subject because standalone has no host to make a realm; the way below needs none.

## Measured on main 4d6b8a1d5 (2026-12-23)

**The files.** 199 test262 files outside `staging/` and `annexB/` contain `createRealm`; 11 are `intl402`, which the runner leaves out. The
other 188 were run with `prepared-census.mts --harness real --jobs 2`: **0 pass**.

| Base verdict (188 files) | Files |
|---|---|
| run-time stop `unmodelled:%GlobalObject%` (the stand-in's `globalThis.Array` read) | 177 |
| a JavaScript exception | 3 |
| stop in `callVector` | 1 |
| compile refusal (`WeakRef`, `FinalizationRegistry`, `DisposableStack`, `AsyncDisposableStack` not in scope, a tagged template, a closure without a return type, a class heritage #8167) | 7 |

The 177 do not reach the realm question: on main `globalThis.Array`, `this.Array` and `g.Array` (with `g = globalThis`) all stop at that
named stop, while `{ Array: Array }` works. PR 8599 (#8551) is the open work on this gap.

**Classes,** by a text search of each file (list and per-file verdicts: `plan/log/8781-second-realm-20261223/census-4d6b8a1d5.tsv`):

| Class | Needs | Files |
|---|---|---|
| 1. Second copy | only the other realm's built-ins | 94 |
| 2. Realm of a function | `new other.Function()`, `Reflect.construct(…, newTarget)`, species | 70 |
| 3. Code in the other realm | `other.eval(text)`, `other.Function(text)`, `evalScript(text)` | 21 |
| `ShadowRealm` | not this issue | 3 |

16 files make two to four realms; none calls `createRealm` on the realm it got. The text search is rough: some class-1 files turn out to need
ArraySpeciesCreate across realms (class 2).

**Session E's experimental pass, applied by hand to this main** (`claude/ir-8781-second-realm` 0aac343e25; its own assembly `realm.mts`,
which writes `__js2wasm_realm_globals() { return { Array: Array, … } }` with the names the test spells, instead of the runner's harness):

| | One kernel, same assembly | Two kernels |
|---|---|---|
| Files that return (of 188) | 54 of the 68 on the right | 68 (class 1: 62, class 2: 6) |
| Module of those 68, median | 367,381 B | 552,499 B (×1.53, range ×1.50–×1.66) |
| Compile CPU of those 68, median | 5.1 s | 4.3 s (one run each, within noise) |

Two findings change the plan:

- **54 of the 68 also pass with one kernel.** They only need the stand-in's global to answer its built-ins, and their assertions hold when
  both realms are one, so they cannot show that a second realm is right. Making only the stand-in work would count them, but it is not this
  issue and it would make every program that keeps `$262` (about 616 files by a text search) hold every built-in it names. Not proposed.
- **Only 14 files need the copy itself:** the 9 `RegExp.prototype.<flag>/cross-realm.js`, `Symbol/for` and `Symbol/keyFor`
  `cross-realm.js`, the two `Error.prototype.stack` getter and setter files, and `harness/assert-throws-same-realm.js`.

Of the 32 class-1 files the pass does not bring: 18 end in a JavaScript exception (most are `create-proto-from-ctor-realm-array`, species
across realms), 6 at `call through a value of a built-in the realm cannot call`, 3 at `new` with a function `prototype`, 2 each at BigInt
objects, a Proxy `[[Set]]` without a trap, and a TypedArray internal method.

**PR 8599 (#8551), head cebf5dac1, probed:** after one `globalThis[k]` read the program holds every constructor family, and `g.Proxy`
through an alias answers too (module 430 kB). But the test262 prelude followed by one `globalThis[k]` line ends in the compile-time invariant
`native builtin function requests: invalid Script global enumeration`; on main the same program stops at run time instead. Because of that the
size of a whole-realm copy is not measured yet. Not yet reported to that lane.

## Implementation Plan

### Where the copy is made

A pass over the finished module (Session E's first candidate), not a kernel emitted per realm:

- The kernel's bodies are written once, for one realm. Emitting them under a second key would split every family's reservation pack
  (`reserveKernelResources` reserves types, functions and globals together) and touch every resource file of the kernel.
- The pass runs after `finalizeInternalGcProgram`, only when the module carries the realm slots below. A module without them is returned
  unchanged, so a program without `createRealm` keeps its bytes: the pass is not on its path.

New module `src/backend/wasmgc/program/realm-copies.ts` (pure: module in, module out):

1. **Which globals are a realm's.** Not a mark on `GlobalDef` and not a new parameter of `reserveGlobal` (the experiment's way): the
   kernel's pack (`NativeBuiltinFunctionReservations`) already names them: `globals.realm`, `globals.objectPrototype`, `globals.state`,
   `globals.realmReady`, every `entries[].singleton` and `objects[].global`. One function `realmGlobals(pack)` next to the pack's other
   inventory lists them. The rest stays one per module because it is the agent's: the exception tag, `__undefined`, interned booleans,
   well-known symbols and the `Symbol.for` table, the call registers of `native-invocation.ts`, the promise job queue, immutable string tables.
2. **What is copied:** the functions that reach a realm global, directly or by a call, as far as the realm entry reaches them. Each body is
   copied once per realm with its calls and `global.get/set` renamed. A copied function used as a value is declared again
   (`declaredFuncRefs`); element segments and the start function are checked and rewritten the same way (the experiment did not look).
3. **Routing by the [[Realm]] field,** not by asking each realm's `match` in turn. A built-in function already holds its realm
   (`BUILTIN_FUNCTION_REALM_FIELD`, the identity struct stored in `globals.realm`). The functions that answer for every realm (the built-in
   caller, `__construct:N`, `match`, `unmodelled`) keep their index; their new body reads the realm of the callee or object and calls that
   realm's copy. The pass gets them as handles from the slots, never by name.
4. **The realm entry:** one kernel function `realm-global: () -> extern` that initializes its realm and returns its `%GlobalObject%`. The
   pass makes one copy per realm and replaces the entry by a counter over the copies; a call past the count ends at a named stop.

### What the compiler adds besides

- **Prelude:** `createRealm` takes its `global` from the private name `__js2wasm_create_realm()`, with the same `ReferenceError` fallback
  to today's stand-in that `evalScript` has for `__js2wasm_global_script_eval`, so the JS-host lane keeps its verdicts.
- **Front end:** the private call is recognised like `__js2wasm_detach_array_buffer` (`callsHostDetachEntry` in
  `function-object-lowering.ts`): one helper call, legalized as a realm call of the entry.
- **Count:** the number of `createRealm(…)` call expressions in the program. With zero (a program that keeps `$262` and never calls it) the
  private call lowers to the named stop and nothing is reserved. Expected, not measured: such a program gets smaller, since the stand-in's
  25 member reads and 7 closures go. Its bytes change through the prelude text, so its verdict is what the guard checks.
- **Holding:** a program with a count above zero holds every constructor family, the switch PR 8599 adds for `globalThis[k]`; the copy's
  global object then answers `other.Array` by the same Get as `globalThis.Array`.
- **Slots:** the module carries `realmCopies?: { count, pack handles, entry, routed handles }`, attached where the kernel is reserved, in
  the way `module.invocationContext` is attached in `program-consumer.ts` and read by `liftInvocationContext`.

### Shared files and the edit each needs

`node scripts/pr-file-overlap.mjs --paths …` on the planned set, 2026-12-23 about 11:30Z (open PRs touching each file):

| File | Open PRs | Edit | Why it cannot move |
|---|---|---|---|
| `src/backend/wasmgc/program/native-realm.ts` (hot) | 52 | one line after `reserveNativeBuiltinFunctionResources`: attach the slots | the only place that holds the kernel pack |
| `src/ir/program/dynamic-value-legalization.ts` (hot) | 71 | one row in the helper table for the private entry | every host entry is a row of this table |
| `src/ir/objects/source-plain-objects.ts` (hot; 8599 rewrites it) | 87 | none, if 8599's survey module takes the second trigger | the "holds every family" switch |
| `src/ir/functions/function-object-lowering.ts` | 41 | one branch next to `callsHostDetachEntry` | front end of the private entry |
| `src/backend/wasmgc/program/internal-gc-carriers.ts` | 12 | one call at the end of `finalizeInternalGcProgram` | the finished module |
| `src/ir/types.ts` | 6 | the optional `realmCopies` field | as `invocationContext` |
| `scripts/test262-fyi-runtime.js` | 0 | `createRealm` | |
| new: `realm-copies.ts`, `src/ir/realm/realm-entry.ts`, `tests/issue-8781-*.test.ts` | 0 | | |

### Slices

| Slice | Content | Yield (from the experiment, an estimate for this design) |
|---|---|---|
| 0 | PR 8599 on main, with its invariant on the prelude fixed | none by itself |
| 1 | the pass, the entry, the routing by [[Realm]]; class 1 | up to 68 of 188, of which 14 need the copy itself |
| 2 | GetFunctionRealm for source functions (`new other.Function()` makes a function of the other realm); ArraySpeciesCreate and GetPrototypeFromConstructor ask it | part of 70 |
| 3 | code in the other realm: `other.eval`, `other.Function(text)`; waits for #7487 | 21 |

### Acceptance

- Slice 1: the 188 files before and after, each changed verdict listed; the 1,200-file ES5 sample with 0 pass → not-pass.
- No module has an import for this. A program without the private call has the same bytes (`scripts/prepared-byte-identity.mts`, at least
  20 programs); a program that keeps `$262` without calling `createRealm` keeps its verdict and does not grow.
- Code quality: one list of a realm's globals, taken from the kernel pack; no kernel body in a version for one and one for two realms; no
  function found by its name; one parameterised routing body for the four routed functions.

## Slice 1 as built (2026-12-23)

Stacked on PR 8599 (#8551, head 7be68140e2 after it merged main): it lands after it.

**Modules.**

| Module | Concern |
|---|---|
| `src/ir/program/host-realm-entry.ts` (new) | the private name `__js2wasm_create_realm` and its legalization arm: `js.object.create-realm` with the copy count as its selector, a sibling of `hostDetachArrayBuffer` |
| `src/ir/realm/realm-entry.ts` (new) | front end: the count (`….createRealm(…)` calls in a Script that names the entry), the call's lowering, and the functions that run in their callee's realm (`routedCallee`) |
| `src/backend/wasmgc/program/realm-copies.ts` (new) | the slots (`realmCopySlots`) and the pass (`copyRealms`): held functions, one copy per realm, the three dispatch shapes, `realm-of` by [[Realm]] |
| `src/backend/wasmgc/resources/native-source-objects.ts` | the entry's row `js.object.create-realm`, which shares its body with `js.object.global-binding-object` (`globalObject`, through the existing `heldObject`) |
| `src/ir/prepared-program/program-consumer.ts` | the slots are attached next to `invocationContext`; the receipt check moved into `emittedUnits`, which keeps `materializePhysicalProgram` under its budget |
| `src/backend/wasmgc/program/internal-gc-carriers.ts` | `copyRealms` runs first in `finalizeInternalGcProgram`: the projection passes see the copies as ordinary functions, and the slots' type and function indices are still those of the reservations |
| `src/ir/functions/function-object-lowering.ts` | `callsHostDetachEntry` became `hostEntryLowering`, one lookup for both private entries |
| `src/ir/objects/source-plain-objects.ts` (`methodValueSurvey`) | where the program makes realms, a member call or `new` of a built-in's name holds it as a value, and `@@hasInstance` counts as read: only the built-in caller and `new` of a value answer another realm's built-in, and `instanceof` (#8589) calls the other realm's `@@hasInstance` through the caller |
| `src/ir/dynamic/source-dynamic-contracts.ts` (hot, one line) | `readsGlobalNames` is also true where the program makes realms: the copy's global object answers every built-in |
| `src/ir/program/dynamic-value-legalization.ts` (hot, one row + import) | the helper row |
| `scripts/test262-fyi-runtime.js` | `createRealm` takes `global` from the entry, with the `ReferenceError` fallback to the stand-in (`standIn`), as `evalScript` does |

`native-realm.ts` is not edited: the consumer reaches the kernel pack through `nativeRealmReservationInventory`.

**Routing.** Besides the built-in caller and the `__construct:N` functions, the kernel's own [[Call]] and [[Construct]]
of a built-in (`callVector`, `construct`, `method0`–`method3`) are routed: the dispatcher reaches another realm's
built-in through them. `realm-of` reads the [[Realm]] field over the built-in types; a value that is no built-in is
realm 0 (the null test also keeps an uninitialized copy, whose identity is null, from matching).

**Not this slice.** `new other.Function()` and GetFunctionRealm (slice 2), `other.eval` (slice 3). `new` of a
constructor read from the global object by a computed key aborts on PR 8599's head too (`var g =
globalThis["glob" + "alThis"]; new g.Array()`, "call through a value of a built-in the realm cannot call"); here the
method-name survey holds the constructors for programs that make realms only. Element segments and `call_indirect`
are not copied: no realm function is in a table.

## Results (2026-12-23)

Base: PR 8599 head 7be68140e2 (it had merged main); branch: this PR at b18062c6c1. Runs on this box, 2026-12-23.

**The 188 files** (`prepared-census.mts --harness real`):

| | Base | Branch |
|---|---|---|
| pass | 0 | **47** (lost 0) |
| the 14 that need the copy itself | 0 | 14 |

Branch verdicts of the rest: 63 `new` with a function `prototype` (`new other.Function()`, slice 2), 49 run-time stop
at an unmodelled row of realm 0 (Proxy, Function, GeneratorFunction of the other realm), 11 "call through a value of
a built-in the realm cannot call", 9 JavaScript exceptions (mostly ArraySpeciesCreate across realms), 9 other.
Per-file verdicts: `plan/log/8781-second-realm-20261223/census-slice1.tsv`.

**ES5 guard** (`/home/user/lanes/s5.txt`, 1200 files, `--jobs 2`): 1090 pass on base and on branch, 0 lost, 0 won.

**Programs without `createRealm` are byte-identical**: `scripts/prepared-byte-identity.mts` (805 programs, 761 with
bytes) gives the same output on base and branch, and so do 60 test262 programs assembled with this PR's prelude
(53 with bytes, 20 of them hold `$262`).

**Size of a program that makes a realm** (bytes, unoptimized):

| File | Base | Branch |
|---|---|---|
| RegExp/prototype/global/cross-realm.js | 180,702 | 1,428,481 |
| Symbol/for/cross-realm.js | 189,273 | 1,360,137 |
| harness/assert-throws-same-realm.js | 166,575 | 1,356,590 |
| Array/prototype/map/create-proto-from-ctor-realm-non-array.js | 266,963 | 1,459,274 |

The split of the growth by cause is not measured. Estimate: most of it is `readsGlobalNames` (the copy's global object
answers every built-in, so the program holds every family), the rest one copy of the kernel per call site. A compile of such a program peaks at roughly 4 to 6.5 GB.
Narrowing the held families to those the Script reads off the other realm is follow-up work.

Tests: `tests/issue-8781-second-realm.test.ts`.
