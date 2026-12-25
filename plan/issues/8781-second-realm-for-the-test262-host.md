---
id: 8781
title: "A second realm on standalone: `$262.createRealm` starts a second copy of the kernel"
status: in-progress
assignee: ttraenkler/claude-8781-second-realm
created: 2026-12-23
updated: 2026-12-25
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
loc-budget-allow:
  # 2026-12-23 (#8781): one optional field on IrFunction, `realmOfParameter`, the identity by which the realm copies
  # find the functions they route (review finding: no function found by its name). IrFunction's fields live here.
  - src/ir/core/nodes.ts
  # 2026-12-25 (#8781): the 11-line attachment of the realm copies beside invocationContext in materializePhysicalProgram,
  # unchanged since eb7e93ee77; main b40ec3b24a grew the file from 1480 to 1497 lines, so the merge crosses 1500 (1508).
  - src/ir/prepared-program/program-consumer.ts
func-budget-allow:
  # 2026-12-25 (#8781): one field, `makesRealms`, on the LegalizationProgram literal of programDynamicContracts, which
  # main (bab1f9edd5) grew to its 300-line budget; the record is built in one literal there, a hot file of another lane.
  - src/ir/dynamic/source-dynamic-contracts.ts::programDynamicContracts
  # 2026-12-25 (#8781): the same block (above); main b40ec3b24a grew materializePhysicalProgram to 297 lines, the merge
  # gives 307. Splitting the driver's numbered steps is the consumer's owner's restructure, not this merge's.
  - src/ir/prepared-program/program-consumer.ts::materializePhysicalProgram
import-cycles-allow:
  - ir->backend: 29 # 2026-12-25 (#8781): +1 edge over main's 28 (bab1f9edd5; the baseline file still says 27), src/ir/prepared-program/program-consumer.ts -> src/backend/wasmgc/program/realm-copies.ts, which builds the realm-copy slots the consumer attaches next to invocationContext; the consumer already imports its other emission modules from that directory, and no strongly connected component grows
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
| `src/ir/realm/realm-entry.ts` (new) | front end: the count (`$262.createRealm(…)` calls in a Script that names the entry), `makesRealms` (which turns on storing the names read off another object, `globalNamesByKey`, holding the built-ins called or constructed as values, `methodValueSurvey`, and the legalization's `crossesRealms`), the entry's `typeof`, and the call's lowering |
| `src/ir/bindings/global-typeof.ts` | the entry's `typeof` joins the `typeof <global>` fold (#7106 S1b): "function" in a Script that makes realms, "undefined" in one that does not, so the prelude's `?:` keeps one arm |
| `src/ir/functions/lifted-helper-function.ts`, `src/ir/core/nodes.ts` | `IrFunction.realmOfParameter`: a lifted helper (the built-in caller, `__construct:N`, `shared-functions.ts`) says which parameter's realm it runs in; the consumer reads it, no function is found by its name |
| `src/backend/wasmgc/program/realm-copies.ts` (new) | the slots (`realmCopySlots`) and the pass (`copyRealms`): held functions, one copy per realm, the dispatch shapes (entry, `match`, the unmodelled rows' stop, routed), `realm-of` by [[Realm]]; it refuses a module that names a held function in a table, the start function or a global of no realm |
| `src/backend/wasmgc/resources/native-source-objects.ts` | the entry's row `js.object.create-realm`, which shares its body with `js.object.global-binding-object` (`globalObject`, through the existing `heldObject`) |
| `src/ir/prepared-program/program-consumer.ts` | the slots are attached next to `invocationContext`; the receipt check moved into `emittedUnits`, which keeps `materializePhysicalProgram` under its budget |
| `src/backend/wasmgc/program/internal-gc-carriers.ts` | `copyRealms` runs first in `finalizeInternalGcProgram`: the projection passes see the copies as ordinary functions, and the slots' type and function indices are still those of the reservations |
| `src/ir/functions/function-object-lowering.ts` | `callsHostDetachEntry` became `hostEntryLowering`, one lookup for both private entries |
| `src/ir/objects/source-plain-objects.ts` (`methodValueSurvey`) | where the program makes realms, a member call or `new` of a built-in's name holds it as a value, and `@@hasInstance` counts as read: only the built-in caller and `new` of a value answer another realm's built-in, and `instanceof` (#8589) calls the other realm's `@@hasInstance` through the caller |
| `src/ir/realm/global-names-by-key.ts`, `src/ir/realm/builtin-global-binding.ts` | (names commit, below) the realm stores the built-in names read as members of another object; `source-dynamic-contracts.ts` is no longer edited |
| `src/ir/program/dynamic-value-legalization.ts` (hot, one row + import) | the helper row |
| `scripts/test262-fyi-runtime.js` | `createRealm` takes `global` from the entry where `typeof` says it is a function, else the stand-in; its comments moved out of its body, whose source text every program that keeps `$262` holds |

`native-realm.ts` is not edited: the consumer reaches the kernel pack through `nativeRealmReservationInventory`.

**Routing.** The built-in caller, the `__construct:N` functions and (third review round) the kernel's
[[GetPrototypeOf]] of a function are routed. The kernel's [[Call]] of a built-in is not: it calls the function the
object holds, which is its realm's (the first rounds routed `callVector`, `construct` and `method0`–`method3` too;
no program answered differently without them). `realm-of` reads the [[Realm]] field over the built-in types; a value
that is no built-in is realm 0 (the null test also keeps an uninitialized copy, whose identity is null, from matching).

**Not this slice.** `new other.Function()` and GetFunctionRealm (slice 2), `other.eval` (slice 3). `new` of a
constructor read from the global object by a computed key aborts on PR 8599's head too (`var g =
globalThis["glob" + "alThis"]; new g.Array()`, "call through a value of a built-in the realm cannot call"); here the
method-name survey holds the constructors for programs that make realms only. Element segments, the start function and
the inits of globals of no realm are not copied: the pass refuses a module where one names a held function.

**Unmodelled rows.** The kernel's dispatch of the unmodelled rows compares the object with its realm's held objects
and calls the row's named abort. A read on another realm's object reaches realm 0's dispatch (the generic Get is
realm 0's), so the shared dispatch tries each initialized realm's rows in turn, each body without its final stop, and
stops past the last: the trap names the row (`…:unmodelled:%GlobalObject%`) and the copy (`…:unmodelled:realm-1`).

**A count past the copies** calls `realm-copies:create-realm-past-the-copies`, a function whose name is the stop.

## Results (2026-12-23)

Base: PR 8599 head 7be68140e2 (it had merged main); branch: this PR after the second review round. Runs on this box,
2026-12-23.

**The 188 files** (`prepared-census.mts --harness real --jobs 1`):

| | Base | Branch |
|---|---|---|
| pass | 0 | **47** (lost 0) |
| the 14 that need the copy itself | 0 | 14 |

Branch verdicts of the rest: 63 `new` with a function `prototype` (`new other.Function()`, slice 2), 25 the
unmodelled row `%Proxy%` and 24 the unmodelled row `%GlobalObject%` (`other.eval`, `other.parseInt`, …) of the other
realm, 11 "call through a value of a built-in the realm cannot call", 9 JavaScript exceptions (mostly
ArraySpeciesCreate across realms), 9 other. Per-file verdicts: `plan/log/8781-second-realm-20261223/census-slice1.tsv`.

**ES5 guard.** The full sample (`/home/user/lanes/s5.txt`, 1,200 files, first round): 1,090 pass on base and branch, 0
lost. The second round changed the prelude, so its 230 files that name `$262` or `global` ran again: 184 pass on base
and branch, 0 lost, 0 won.

**Programs that keep `$262` and never call `createRealm` shrink** against main's prelude: the stand-in's comments left
`createRealm`'s body (a program holds the source text of each function it keeps), and the `typeof` fold leaves the
entry's call out. 10 programs, bytes, unoptimized:

| Program | Base code, main's prelude | Branch code, main's prelude | Branch code, this prelude |
|---|---|---|---|
| `typeof $262.createRealm` | 100,671 | 100,671 (same sha) | 97,229 |
| `var f = $262.createRealm` | 100,671 | 100,671 (same sha) | 97,229 |
| `$262.detachArrayBuffer` | 114,596 | 114,596 (same sha) | 111,154 |
| `$262.evalScript` + `globalThis[k]` | 486,543 | 486,543 (same sha) | 483,101 |
| `o.createRealm()` on another receiver + `$262` | 100,092 | 100,092 (same sha) | 96,650 |
| `globalThis[k]` | 485,204 | 485,204 (same sha) | 481,762 |
| 3 programs without `$262` | | same sha | same sha |
| 1 program the compiler refuses | refused | refused | refused |

**Size and compile time of a program that makes a realm** (`hash262.mts`, the census assembly, bytes, unoptimized):

| File | Base | First round | Branch |
|---|---|---|---|
| RegExp/prototype/global/cross-realm.js | 180,702 | 1,428,481 | 1,131,507 (14.2 s) |
| Symbol/for/cross-realm.js | 189,273 | 1,360,137 | 1,087,083 (10.8 s) |
| harness/assert-throws-same-realm.js | 166,575 | 1,356,590 | 1,093,819 (11.5 s) |
| Array/prototype/map/create-proto-from-ctor-realm-non-array.js | 266,963 | 1,459,274 | 1,181,160 (11.2 s) |

The review measured the split on the RegExp file: about +454 kB is the copy of the kernel, about +520 kB holding
every family. Holding only the families a Script reads off `createRealm().global` is the next slice (1b): it needs a
global object that holds some built-ins by name, which is PR 8599's `globalNames` mechanism in the hot
`source-plain-objects.ts` and `source-dynamic-contracts.ts`, so it waits for 8599 to land.

**Compile time.** The review's 676 s for `p3.js` is an artifact of its probe: the probe runs the source in node, in
the compiler's own process, before it compiles, and the source writes `Array.prototype.q`. A changed
`Array.prototype` turns off the settled verdicts (`src/shared/contracts/settled-verdict.ts`), so every currentness
check re-runs at each use (`--cpu-prof`: 300 s in `preparedIrDataMismatch` under `assertNativeObjectAccessRequirementsCurrent`).
The same source compiled in a clean process takes 25 s.

## Merge with main and names instead of every family (2026-12-24)

Merged with main 94ce923c99. The realm copies work on the neutral instructions main's program passes use now.

The program no longer holds every built-in where it makes realms: it stores the names it reads as members of an object
that is not its own global object (`otherRealmNames` in `src/ir/realm/global-names-by-key.ts`), on the key table of
#8679. Prelude, `$262.createRealm()` and one member read: 24.8 s and 1,093,276 bytes before, 4.9 s and 294,883 bytes now.

The 188 files, worker pool of 3, `TEST262_COMPILER_PATH=ir`: main 94ce923c99 0 pass, this branch **46**, none lost.
Against the 47 of the slice before the merge, 8 are open again: `TypedArrayConstructors/internals/{Get,Set,Delete,
HasProperty}/**/detached-buffer-realm.js` read `other[TA.name]`, a composed name. Storing every typed array for them ran
out of the worker's 1 GB, so they stop by name. 12 `TypedArrayConstructors/ctors*/**/proto-from-ctor-realm*.js` files
pass the 30 s compile limit; main fails them too (`new other.Function()`, slice 2).

805 ordinary programs keep their bytes (`prepared-byte-identity.mts`), and 110 files that name another part of `$262`
keep their verdict.


## Merged with main 0adeb0f6b3 (2026-12-24)

No conflicts. A second, independent merge of main ef4490b73e into the head before the names commit resolved the ten
conflicts the same way (differences only in formatting).

Measured on this box, 2026-12-24, base main 0adeb0f6b3 (the 188 files on ef4490b73e: 0 pass), `prepared-census.mts --harness
real --jobs 1`, no compile time limit:

| What | Main | Branch |
|---|---|---|
| 188 createRealm files | 0 pass | **46 pass**, 0 lost |
| ES5 sample files naming `$262` or `global` (230 of `s5.txt`) | 184 | 184 (0 lost, 0 won) |
| 10 proving programs (`prepared-byte-identity.mts --to 10`) | | same bytes |
| 60 test262 assemblies without `createRealm` (each tree's prelude) | | 36 same (6 of them refused on both), 24 keep `$262` and shrink 3,442 B |

Holding every built-in instead (the merge without the names commit) passes 54 of the 188 here: the same 46, the 8
`TypedArrayConstructors/internals/{Get,Set,Delete,HasProperty}/**/detached-buffer-realm.js` (`other[TA.name]`), and none
the names version passes alone. With a 1 GB heap one of those 8 takes 61 s to compile and is 2,431,063 bytes; the
names version takes 26 s, 1,462,156 bytes, and stops by name. So under the CI runner's 30 s compile limit the 8 are not
expected to pass either way.

Size of a program that makes a realm (bytes, unoptimized; compile time in a fresh `tsx` process, start-up included):

| File | Main | Branch |
|---|---|---|
| RegExp/prototype/global/cross-realm.js | 159,282 | 643,053 (11.2 s) |
| Symbol/for/cross-realm.js | 164,403 | 501,157 (10.9 s) |
| harness/assert-throws-same-realm.js | 146,327 | 435,454 (9.3 s) |
| Array/prototype/map/create-proto-from-ctor-realm-non-array.js | 241,087 | 729,583 (11.1 s) |

Branch verdicts of the other 142: 64 `new` with a function `prototype` (slice 2), 37 the unmodelled row
`%GlobalObject%` (includes the 8 composed names), 25 `%Proxy%`, 9 JavaScript exceptions, 3 "call through a value of a
built-in the realm cannot call", 4 other. Per-file verdicts: `plan/log/8781-second-realm-20261223/census-slice1.tsv`.

Open: slice 2 (GetFunctionRealm, `new other.Function()`), slice 3 (`other.eval`), composed names off another realm.

Tests: `tests/issue-8781-second-realm.test.ts`.

## Second review round (2026-12-24)

Verdict FIX-FIRST. Findings and what changed:

| # | Finding | Resolution |
|---|---|---|
| 1 | blocker: the copy's global object listed realm 0's Script `var`s (`Object.keys`, `for-in`, `Object.assign`, `getOwnPropertyNames`, descriptor, define) | Fixed at the cause. The global object's key table is one of the realm's globals, so each copy got a copy of the program's table, and the copy's initializer stored the Script's declared keys as properties. A copy now gets the realm's table without the Scripts' declarations (`nativeRealmCopyGlobalKeys`, `native-builtin-functions.ts`; `RealmCopySlots.globalKeys`). Tracing it found a second wrong answer of the same kind: the rows that refuse a partial receiver (the own-key lists and the integrity rows) compared the receiver with their own realm's held objects only, so `Object.getOwnPropertyNames(other.Array.prototype)` answered 6 names (node: 40). Each realm's version of those rows now refuses every other realm's receivers too (`nativePartialReceiverRefusals`, one table `PARTIAL_RECEIVER_ROWS` for both the bodies and the pass; `refuseEveryRealm`), including the realm root and `Function.prototype`, which the front end refuses by identity only for its own realm (`PARTIAL_PROTOTYPES`). Such a receiver without a row of its own stops in `realm-copies:partial-receiver-of-another-realm`. |
| 2 | major: p3 compiles in 139.5 s / 2.56 GB | Not reproduced in a clean process: the probe runner runs the source in node inside the compiler's process first, and p3 writes `Array.prototype.q`, which turns off the settled verdicts. Same tree, same bytes (sha256 `86a346…`): 131.7 s / 2.48 GB with the in-process node run, 11.8 s / 1.06 GB without (peak RSS of the process tree). `--cpu-prof` of the clean run: 10.0 s in `compile`, of which 4.1 s `materializePhysicalProgram`, 2.8 s `prepareWholeIrProgram`, 1.0 s `finalizePipelineModule` (the copy pass included); no phase stands out. After this round: 12.0 s, 1.00 GB, 1,154,243 bytes. |
| 3 | minor: a missed name's stop does not say which key | The key is a run-time value (`other[TA.name]`), which a trap cannot carry without becoming an answer. Each copy now has its own unmodelled rows' stops, so the innermost frame names the realm: `native-realm:builtins:unmodelled:%GlobalObject%:realm-1`. The census now tells those stops from realm 0's. The doc in `global-names-by-key.ts` says what the stop names. |
| 4 | minor: two near-identical walks in `global-names-by-key.ts` | One walk fills both sets (`globalNamesByKey` answers `byKey` and `otherRealm`). |
| 5 | minor: stale `makesRealms` doc | Rewritten: points at `globalNamesByKey`'s `otherRealm` and `methodValueSurvey`. |
| 6 | minor: other realms' names go into `stored`, not `escaped`/`live` | Why-comment at the use (`builtin-global-binding.ts`): no bare name reads them, and every member write of the program's own global object stops. Probed: `globalThis.Map = 1` and `this.Set = 2` in a program that reads `other.Map` stop. |
| 7 | minor: no test for a missed name, none for finding 1 | Tests: `Object.keys`/`for-in` of the copy's global object, and nine stops (own names, descriptor, define, assign of the copy's global object; own names of the copy's `Array.prototype` and `Object.prototype`; realm 1's own names of realm 0's root; `other['Ma' + 'p']`; `with (other)`). |
| 8 | nit: `record.new`'s `sourceClosure.target` is not renamed | Comment at `calleeOf`: it is metadata no body calls (`guarded-prototype-methods.ts` reads its `method`). |
| 9 | process: 13 commits behind main | Merged main f04c42c8a5. |

Measured 2026-12-24 on this box, base main f04c42c8a5 (a fresh `git archive`), `prepared-census.mts --harness real --jobs 1`:

| What | Main | Branch |
|---|---|---|
| 188 createRealm files | 0 pass | **46 pass**, 0 lost (the same 46 as before this round) |
| ES5 sample files naming `$262` or `global` (230 of `s5.txt`) | 184 | 184 (0 lost, 0 won) |
| 805 proving programs (`prepared-byte-identity.mts`) | | same bytes |

The 142 others: 64 `new` with a function `prototype` (slice 2), 37 `unmodelled:%GlobalObject%:realm-1`, 25 `unmodelled:%Proxy%:realm-1`, 9 JavaScript exceptions, 3 "call through a value of a built-in the realm cannot call", 4 other.

Size and compile time of a program that makes a realm (bytes, unoptimized; a fresh `tsx` process, start-up included):

| File | Main | Branch |
|---|---|---|
| RegExp/prototype/global/cross-realm.js | 159,282 (6.9 s) | 638,604 (10.2 s) |
| Symbol/for/cross-realm.js | 164,403 (7.0 s) | 496,714 (9.9 s) |
| harness/assert-throws-same-realm.js | 146,327 (6.7 s) | 431,011 (9.4 s) |
| Array/prototype/map/create-proto-from-ctor-realm-non-array.js | 241,087 (7.5 s) | 725,122 (11.8 s) |

## Third review round (2026-12-24)

A fresh-context review of the PR merged with main be2e654e71 (about 65 programs against node, a `vm` context as the
other realm) found four causes of wrong answers without a stop, and smaller points. Findings and what changed:

| # | Finding | Resolution |
|---|---|---|
| 1 | A function's [[Prototype]] walk (`functionChainAnswer`) names the running realm's prototypes: `o.Array instanceof Function` true, `o.Array instanceof o.Function` false, `Function.prototype.isPrototypeOf(o.Array)` true | Fixed. Where the program makes realms (`LegalizationProgram.makesRealms`, `crossesRealms`), the walk follows the links: a shared function `__function_chain` (`functionChainWalk`, `dynamic-function-operations.ts`) reads `js.object.get-prototype-of`, answers true at `prototype`, goes on by itself for a function link and by `js.object.inherits` for an ordinary one. The walk reads no realm's names, so it needs no routing. Other programs keep the static answers (same bytes). |
| 2 | A built-in that constructs another realm's constructor throws "Constructor X requires 'new'" (`Promise.resolve.call(o.Promise, 1)`, `then.call`, ArrayBuffer `slice` species, the reverse direction) | Fixed. Where the program makes realms, `constructAnyOr` (Array.from/of, NewPromiseCapability, ArrayBuffer slice), the RegExp and TypedArray species constructions and `new` construct through the shared `__construct:N` (`constructShared`, `dynamic-proxy-invocation.ts`), which runs in a built-in callee's realm. IsConstructor is asked first in the running realm, so `new (o.Array.of)()` throws the running realm's TypeError (smaller finding 1). The same helper replaces the proxy arm's copy in `constructAnyOr`. |
| 3 | All copies share `__array_chain_checked_keys` | Fixed. The key count is a realm global: `nativeRealmReservationInventory` names it (`arrayCheckedKeys`, one line in `native-realm.ts`) and `realmCopySlots` lists it with the kernel's. |
| 4 | Functions made in another realm's built-ins get realm 0's Function.prototype (`o.Array.of.bind(null, 1)`, the resolving functions of `new o.Promise`) | Fixed, not stopped. A source closure has no [[Realm]]: its implicit [[Prototype]] is the %Function.prototype% of the realm whose kernel reads it. Two changes, both only where the program makes realms: (a) a bound function and an anonymous built-in (`js.closure.bind`: bind, the promise functions) are linked to their prototype (`linkPrototype`, `dynamic-function-methods.ts`: bind's target's, an anonymous built-in's running realm's); (b) the kernel's [[GetPrototypeOf]] is routed by its function, so a source function, which is realm 0's, answers realm 0's %Function.prototype% in every copy (`o.Object.getPrototypeOf(function () {}) === Function.prototype` was false on the PR head too; with (a) alone, `o.Function.prototype.bind` of a source function would link to realm 1's). |
| 5 | `new (o.Array.of)()` throws `o.TypeError` | Fixed (row 2). |
| 6 | The tests stay green without `realmOfParameter` on `__construct:N` and without `ROUTED_ROLES`; no rows for `new o.X()` or 1–4 | Fixed. Four new tests (`new o.X()` and construction across realms; the link walk; functions another realm makes; each realm's arrays). Ablations, each run on the test file: without `realmOfParameter` on `__construct:N` 2 tests fail, without the routed [[GetPrototypeOf]] 2, without the built-in caller's 6, without the per-realm key count 1. The routed [[Call]] roles (`callVector`, `construct`, `method0`–`method3`) changed no answer of the tests or of 5 more probes (a getter read by the kernel's Get, `@@species`, `map` with another realm's callback, `Reflect.apply`): a call of a built-in calls the function its object holds, which is its realm's. They are removed. The node oracle now runs both realms in fresh `vm` contexts, so a body that writes a built-in prototype does not change the compiler's realm. |
| 7 | Stale `makesRealms` doc and plan table about `source-dynamic-contracts.ts` | Fixed: the table rows above, and the `makesRealms` doc names `crossesRealms`. `source-dynamic-contracts.ts` gets one field instead (`makesRealms`, the program flag the legalization reads; `programObjects` is at its function budget). |
| 8 | `functionSignatures`, `i32`, `when` in `realm-copies.ts` repeat `invocation-context.ts` and `emit-idioms.ts` | Fixed. `physicalFunctionSignatures` in `wasm/physical/type-layout.ts`, used by both passes; `i32Const`, `i32Local`, `ifEmpty`, `localGet` from `emit-idioms.ts`. |
| 9 | (found while measuring) ArraySpeciesCreate read the @@species of another realm's %Array%: the 5 `Array/prototype/*/create-proto-from-ctor-realm-array.js` files ended in a JavaScript exception (the species getter ran; spec §10.4.2.3 step 5.c: another realm's %Array% is no species constructor) | Fixed. Where the program makes realms, a constructor that is not the running realm's %Array% is asked whether it is its own realm's (`__realm_array`, a shared function routed by its operand, `dynamic-array-species.ts`); then the result is an Array of the running realm. `inline-small.ts` no longer inlines a function with `realmOfParameter`: inlined into its caller, the test ran in the caller's realm. The 5 files pass. |

Not this slice (named stops, probed): TypedArray species with another realm's constructor stops at "TypedArraySpeciesCreate with a built-in constructor"; `Reflect.construct` of another realm's constructor at "Reflect.construct of a built-in target"; `Map.prototype.get.call(new o.Map)` and `Set.prototype.has.call(new o.Set)` at "call through a value of a built-in the realm cannot call".

Measured 2026-12-24 on this box, base main 5d460360d7 (a fresh `git archive`), branch = this round on the PR head
63291b57d9, `prepared-census.mts --harness real --jobs 1`; probes compiled in a clean process (node's answer in a
process of its own):

| What | Main | Branch |
|---|---|---|
| 188 createRealm files | 0 pass | **51 pass**, 0 lost (the 46 before this round, and the 5 `Array/prototype/*/create-proto-from-ctor-realm-array.js`) |
| ES5 sample files naming `$262` or `global` (230 of `s5.txt`) | 184 | 184 (0 lost, 0 won) |
| 805 proving programs (`prepared-byte-identity.mts`) | | same bytes (empty diff) |
| the second review's 41 probes | | 4 agree with node, 33 stop by name after agreeing answers, 3 refused, 1 agrees (an async line) |
| this round's 10 probes (about 60 checks) | | 9 agree, 1 stops by name (`Reflect.construct`) after agreeing answers |

The 137 others: 64 `new` with a function `prototype` (slice 2), 37 `unmodelled:%GlobalObject%:realm-1`, 25
`unmodelled:%Proxy%:realm-1`, 4 JavaScript exceptions (3 `ShadowRealm`, `RegExp.escape`), 3 "call through a value of a
built-in the realm cannot call", 4 other.

Size of a program that makes a realm (bytes, unoptimized): RegExp/prototype/global/cross-realm.js 645,101 (+6,497),
Symbol/for/cross-realm.js 502,636, harness/assert-throws-same-realm.js 436,957,
Array/prototype/map/create-proto-from-ctor-realm-non-array.js 729,846.

Also: the import-cycles ratchet counts `program-consumer.ts -> realm-copies.ts` as a 28th two-way `ir->backend` edge
(main 27); the grant is in the frontmatter.

## Fourth review round (2026-12-24)

A fresh-context review of 0aea1ff729 (about 75 probes against node) found one wrong answer without a stop and three
quality points.

| # | Finding | Resolution |
|---|---|---|
| 1 | major: `__construct:N` ran a callee that is no built-in in realm 0, also where another realm's built-in called it: a revoked proxy or a `construct` trap that returns a primitive threw the main realm's TypeError from `o.Array.from.call`, `o.Array.of.call`, `o.Promise.resolve.call` | Fixed in `realm-copies.ts`, for every routed function at once instead of a fallback per entry. A proxy has no [[Realm]] of its own: its [[Construct]] and [[GetPrototypeOf]] steps throw in the running realm, the caller's. `realm-of` answers `CALLERS_REALM` (-1) for the proxy carrier (`RealmCopySlots.proxies`). Each copy calls a held routed function through a route of its own (`Realm.routes`), which reads -1 as its copy; the module's handle reads it as realm 0. A built-in still runs in its [[Realm]], a source function in realm 0, as before. Cost: +192 B / +268 B on two createRealm programs (`RegExp/prototype/global/cross-realm.js`, `Array/prototype/map/create-proto-from-ctor-realm-non-array.js`, no harness). |
| 2 | The `crossesRealms ? constructShared(…, notAConstructor) : own` choice is copied at four sites | Fixed: `constructInCalleesRealm` next to `constructShared` (`dynamic-proxy-invocation.ts`), called by `dynamic-construct.ts`, `regexp-species.ts`, `dynamic-typed-array-species.ts`. The fourth site, `constructAnyOr`, takes its caller's `otherwise`, so it calls `constructShared` directly. |
| 3 | `notAConstructor` duplicates `notConstructor` | Fixed: one exported `notConstructor` in `dynamic-function-operations.ts` (`typeErrorAnswer`, the same instructions as the old `throwing` form), used by `proxyConstruct`, `dynamic-buffer-slice.ts` and the helper above. |
| 4 | nit: `const [no, resultType] = [notInstance, BOOLEAN]` | Fixed. |
| 5, 6 | info: the `inline-small.ts` guard; the `ir->backend` grant | No change. |
| 7 | info: with the prelude every program differs from main | No change in the PR: without the prelude the bytes are main's (row below). With it, programs differ by the prelude change. The 386 B string global (`__js2wasm_create_realm`) is main's: main compiles the `typeof` of the undeclared name and keeps the key; the PR folds the `typeof` and holds no such string, so nothing is left to drop. |

New test: "constructs a proxy that another realm's built-in constructs in that realm, and a source function in its own"
(revoked proxies of either realm, a `construct` trap that returns 1, `Reflect.construct`, `getPrototypeOf` of a
revoked proxy in both directions, a source function with a primitive `prototype`).

Measured 2026-12-24 on this box. Base main af430402f6 (fresh `git archive`), branch = this round merged with it
(fa06964041; the same numbers on main 0339183a1d before the last merge).
`prepared-census.mts --harness real --jobs 1`; probes compiled in a clean process, node's answer from a process of its
own (a fresh `vm` context as the other realm).

| What | Main | Branch |
|---|---|---|
| 188 createRealm files | 0 pass | **52 pass**, 0 lost (the 51 before, and `RegExp/escape/cross-realm.js`, which main's `RegExp.escape` makes pass) |
| ES5 sample files naming `$262` or `global` (230 of `s5.txt`) | 184 | 184 (0 lost, 0 won) |
| 805 proving programs (`prepared-byte-identity.mts`, no prelude) | | same bytes (empty diff) |
| the third review's 67 probe files (on 2840277e60) | | 38 agree, 29 stop by name after agreeing answers, 0 wrong (`qq/q6` is an async line node's oracle does not drain) |
| `tests/issue-8781-second-realm.test.ts` | | 11/11 (also on 97f69f890c, before the merges) |

## Merged with main after PR 8393, and Session E's array iteration (2026-12-25)

Merged main 1684a0b177 (13 conflicts), ea2e96f2b3 (1), bab1f9edd5 (4), aa831868f5 (3) and 1778ad72df (0). What changed beyond keeping both sides:

- The realm entry is a row of #8987's table of private entries (`functions/private-entries.ts`); `lowerCreateRealmCall`
  refuses by name a call outside a Script's `$262.createRealm`.
- Main moved `functionChainAnswer` to `program/prototype-chain.ts` and (#9020) walks a function's links with the
  kernel's `js.object.function-inherits` where a program may change a function's [[Prototype]]. That is the walk this
  slice had built as the shared function `__function_chain`, which is gone: a program that makes realms takes main's
  walk too (its [[GetPrototypeOf]] is routed into the function's realm). Without that arm the test "walks a
  function's [[Prototype]] links, whichever realm made it" fails.
- `program-consumer.ts` would pass its line budget with main's growth: the realm entry and its count are found in
  `realmCopySlots` (`realm-copies.ts`), next to the slots.
- Main's #9073 gives ArraySpeciesCreate and the RegExp species copy one construction, `constructSpecies`, beside
  `constructAnyOr` on a shared `constructSharing` (`dynamic-proxy-invocation.ts`). The realm choice of this slice moved
  into `constructSharing`: where the program makes realms, every callee goes through `constructShared`, with its
  caller's `otherwise` or `new`'s TypeError. So `regexp-species.ts` is main's again, and ArraySpeciesCreate's
  constructor of another realm runs in that realm too. Measured on aa831868f5 and again on 1778ad72df: 188 createRealm files 0 → 81 (the same
  81 as before the merge), ES5 sample files naming `$262`/`global` 187 → 187, 805 proving programs same bytes.
- #9011 answers a realm's own global object's names from its key table, so another realm's version of
  `js.object.own-names` walked a copy's global object as an ordinary object (`Object.getOwnPropertyNames(other).length`
  4, node 63, no stop). Each realm's version now refuses every other realm's global object for a list of names
  (`readsGlobalKeyTable`, `nativePartialReceiverRefusals`): it stops at `unmodelled:%GlobalObject%:realm-1`.
- Session E's patch (#8775, 2026-12-24 17:04Z): where the program makes realms, the survey holds %Array.prototype.values%
  and `next` and counts @@iterator as read, so another realm's AggregateError, Map, Set and Array.from iterate this
  realm's arrays. Reviewed with 17 node probes (vm context as the other realm): 17 agree; `new other.Set("ab")` stops by
  name in `__iterator_open:realm-1`. New test "iterates this realm's arrays in another realm's built-ins".

Measured 2026-12-25, base main bab1f9edd5 (a fresh worktree), branch ee44f06908 (the same numbers on ea2e96f2b3), `prepared-census.mts --harness real
--jobs 1`:

| What | Main | Branch |
|---|---|---|
| 188 createRealm files | 0 pass | **81 pass**, 0 lost (`Error/isError/errors-other-realm.js` among them) |
| ES5 sample files naming `$262` or `global` (230 of `s5.txt`) | 187 | 187 (0 lost, 0 won) |
| 805 proving programs (`prepared-byte-identity.mts`, without the prelude) | | same bytes (empty diff) |

