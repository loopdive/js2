---
id: 7998
title: "Module boundary: start-up runs once, a failed start-up closes the module, the host cannot write exported bindings"
status: in-progress
created: 2026-12-15
updated: 2026-12-21
priority: high
horizon: s
feasibility: medium
task_type: bugfix
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7985, 7829, 7833]
assignee: "ttraenkler/claude-perf"
reasoning_effort: max
---

# Module boundary: start-up runs once, a failed start-up closes the module, the host cannot write exported bindings

A compiled standalone module has three defects at its edge, where the _host_ (the program that loads the module)
calls it. Its start-up code can be run twice. After a start-up that failed, its exported functions still run, on
half-built data. And the host can overwrite an exported variable, even a `const`, and the module then computes with
the host's value. This issue closes all three: start-up runs at most once, a module whose start-up did not finish
answers every call with an error, and the host can read an exported variable but not change it. Nothing gets
faster. The whole-program facts of #7985 assume this edge (its rules B1 and B3), so they are unsound until it holds.

This issue is the parent of two slices (lead decision L1 for the children of #7682): each slice gets its own issue
file from the allocator when it is dispatched, and its PR sets that file done. Until then the slice table below is
the contract. Slice 1 is [#8016](8016-prepared-module-startup-once.md).

## Problem

Terms. _Start-up_ is the top-level code of the program's files. With the API option `deferTopLevelInit: true` (a
_deferred_ start-up; there is no CLI flag) the module exports it as `__module_init` and the host calls it; without
the option it is the Wasm start function and the engine runs it while it instantiates the module. A _unit_ is one
compiled source function. A _trap_ is a Wasm failure that no `catch` in the module sees, such as a stack overflow;
the host sees an error.

This source, compiled on the Prepared path for `standalone` with a deferred start-up:

```ts
export const table = { kind: 7 };
export let other = { kind: 9 };
export function sameTable(): number {
  return table === other ? 1 : 0;
}
```

becomes (excerpt of the module text, names as printed):

```wat
(global $table (mut externref) (ref.null extern))  ;; a const, yet mutable: start-up stores the object into it
(export "table" (global 73))                        ;; the storage itself is exported
(export "sameTable" (func 16))                      ;; the unit itself is exported
(export "__module_init" (func 92))
(func $__module_init (type 35) call 17)             ;; one call per file, no state
```

| The host                                               | Today                                                 | Probe row |
| ------------------------------------------------------ | ----------------------------------------------------- | --------- |
| calls an export before `__module_init`                 | it runs: `count()` returns 1 instead of 11            | 1         |
| calls `__module_init` twice                            | start-up runs twice: `stillSame()` goes 1 → 0         | 2         |
| calls an export after a start-up that threw or trapped | it runs on half-built data: `kindIsSeven()` returns 0 | 3a, 3b    |
| writes `table.value = other.value` (a `const`)         | accepted; `sameTable()` goes 0 → 1                    | 4         |
| writes `limit.value = 1e9` (a `var`)                   | accepted; `readLimit()` goes 8 → 1000000001           | 4b        |

Probes ran on 2026-12-15 at main `9f759c8dd0` (Node v22.23.5) in `.tmp/acorn-plan/plans/scratch/7998-revise/`,
`7998-check/` and `7998-polish/`, each with its output `<probe>.9f759c8d.out`; the text names the probe it quotes.
Slice 1 commits the probe sources under `plan/notes/7682-acorn/7998/` (L2); the author's first probes at `c44cbb9c41`
are quoted in `plan/notes/7682-acorn/7998.notes.md`. Citations are at `9f759c8dd0`; main `9dc213c3ba` (21:48 UTC) has
moved three of them by at most six lines.

Why:

- The start-up function is one `call` per file and holds no state (`fillStartupAdapter`,
  `src/ir/program-consumer.ts:939-955`). The policy says `exactlyOnce: true` (`src/ir/module-init-plan.ts:172`);
  nothing enforces it.
- An exported function is the unit's own slot (`publishPhysicalExports`, `src/ir/program-consumer.ts:1129-1154`).
- An exported binding is the binding's own global, declared `mutable: true` whatever the declaration says
  (`src/ir/program-abi-contracts.ts:106-129`), because start-up stores the value. A function exported as its value
  (#7833: an `export function` whose signature is not primitive) is such a global too
  (`tests/issue-7833-prepared-export-function-carrier.test.ts:53-54`).
- Without the deferral the engine enforces rows 1 to 3: start-up runs inside instantiation, and a failure leaves no
  instance. The defects of rows 4 and 4b exist in both modes (`probe-boundary3`: host writes accepted without the
  deferral).

The old pipeline has the same start-up defects under `deferTopLevelInit` and exports no bindings (notes §2.3). It
stays as it is: the fix is in code that only the Prepared path runs.

## Measurement

| What                                                             | Result                                                                                                                                                                                                                                                                                                                                                       | Source                                                                                                                                                                                        |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Who compiles with a deferred start-up                            | the test262 standalone lane, Acorn's corpus driver, the Prepared test helper                                                                                                                                                                                                                                                                                 | `scripts/test262-worker.mjs:1640-1643`, `tests/dogfood/acorn-prepared-standalone-corpus.mjs:232-241`, `tests/helpers/prepared-node-agreement.ts:38-45`                                        |
| Target `wasi` with start-up code                                 | every compile refuses ("startup adapter wasi-start-export is not materializable")                                                                                                                                                                                                                                                                            | `probe-boundary`, `probe-boundary4`; `src/ir/program-physical-plan.ts:1144`                                                                                                                   |
| A start-up that finishes later (top-level `await`, async)        | the compile refuses                                                                                                                                                                                                                                                                                                                                          | notes §2.9 (`c44cbb9c41`)                                                                                                                                                                     |
| Exports of Acorn's census module                                 | 41: `__module_init`, 37 program functions, `__stdout_prepare`, `__stdout_char`, `__js_value_unsupported_site` (a global); no import                                                                                                                                                                                                                          | `acorn-exports.9f759c8d.out`; census `module.counts.export`                                                                                                                                   |
| Acorn census                                                     | 18,713,225 function entries per warm parse, 1 of them a host call; `__module_init` 346,406 once; 1,430 functions, 6,618 globals; 3,025,441 B raw, 2,994,301 B after `-O4`                                                                                                                                                                                    | lead's census of `9f759c8dd0` (L5)                                                                                                                                                            |
| Acorn on Session B's box                                         | Prepared warm median 32.42 ms per parse (V8: 4.13 ms), run on PR #8085; duplicate control lanes read +0.43 % and −0.37 % of paired wall; receiver layouts, built by the passes over the finished module (`receiver-layout.ts`), give 1,930,232 direct data hits per parse, and losing them costs 12.84 % of paired warm wall (stress test on `97d685730306`) | Session B, comments 7748881681, 7749728612 and 7749880540 (20:31-21:08 UTC); the +0.43 %: comment 7747310698                                                                                  |
| A state test in front of an export, per host call                | **estimate**: 2.4 ns as written, 0.1 to 0.7 ns after `wasm-opt -O4` (hand-written module, 10 million calls, median of 7)                                                                                                                                                                                                                                     | notes §2.4 (`c44cbb9c41`)                                                                                                                                                                     |
| Byte-identity fixture rows whose module exports a program global | 2 of 805: rows 54 and 270 (`export var x`); 5 more (52, 214, 445, 582, 804) export only the runtime's `__js_value_unsupported_site`, which stays a global; no row defers start-up                                                                                                                                                                            | `fixture-global-exports.mts` (compiles every row as `scripts/prepared-byte-identity.mts` does) and `fixture-census.mjs`, over `tests/fixtures/prepared-proving-programs.json` at `9f759c8dd0` |

There is no speed prize. Predicted for Acorn after slice 1 (**estimate**, from its export list): 38 more functions
(37 entries and `__module_closed`), one more global, and one more function entry per host call (18,713,226 at
`9f759c8dd0`); at 2.4 ns per call, under a millionth of a 32.42 ms parse.

## Slices

| Slice                                                      | Scope                                                                                                                                                                                    | Depends on                                                                | Measurable result                                                                                                                                                                                               |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Start-up runs once, a failed start-up closes the module (done: #8016) | the predicate, the state global, guarded `__module_init`, one guarded entry per exported function, `__module_closed`, the two readers; files of §2                                       | nothing to start; #7986 slice 1 (the entry census, L10) for criterion 1.5 | Problem rows 1 to 3 change; Acorn: +1 entry per host call, +38 functions; timing reported beside the duplicate control lane                                                                                     |
| 2. Exported bindings become read functions                 | `exportedBindingsReadOnly`; the read arm and the unguarded option of the entry builder; exported bindings and #7833 function values published through it; the presentation's global join | slice 1; open question 1                                                  | rows 4 and 4b change; the byte-identity diff holds every fixture row that exports a program global (54 and 270 at `9f759c8dd0`) and no row without an exported binding; Acorn unchanged (it exports no binding) |

Acceptance criteria per slice, each checked by a command, are in §4.

## Implementation Plan

### 1. Design

**Who enforces the life cycle.** `src/ir/program/startup.ts` owns the start-up policy and gets the rule:

```ts
/** The host calls start-up as an export and nothing of ours stands between, so the module must keep "once, then exports". */
export function moduleEnforcesStartup(policy: IrModuleInitInvocationPolicy): boolean {
  return policy.target !== "host" && (policy.kind === "deferred-export" || policy.kind === "wasi-start-export");
}
```

True for standalone with a deferred start-up, and for every WASI start-up (`src/ir/module-init-plan.ts:163-170`
gives WASI `wasi-start-export` whatever the deferral). WASI start-up cannot be built today
(`src/ir/program-physical-plan.ts:1144`), so a unit test of the predicate covers that arm; whoever makes it
buildable builds it through the same module and gets the guard. The linear backend runs under target `host`
(`src/compiler.ts:1192`) and is unchanged.

**The state.** One private `i32` global: 0 fresh, 1 start-up running or failed, 2 evaluated.

```
__module_init():                  the export; start-up units are entered only from here
  if state == 2: return
  if state != 0: __module_closed()
  state = 1
  call each start-up unit, in order
  state = 2

entry of an exported function f:  the export points here; f itself is no longer exported
  if state != 2: __module_closed()
  return f(arguments…)

__module_closed():  unreachable   (a trap)
```

- A second `__module_init` after a finished start-up does nothing, as an ES module is evaluated once.
- State 2 is written in one place, after the last start-up unit returned. A throw or a trap during start-up leaves
  1, with no handler. A host call during start-up (state 1) traps too; a standalone module imports no function (at
  most the exception tag, `src/ir/program-consumer.ts:1217-1219`), so it cannot call the host today.
- An _entry_ is a new function in front of one exported unit. The consumer reserves it with the unit's own
  `physicalSignature(declared)`, the call that reserves the unit (`src/ir/program-consumer.ts:1119`); the ledger's
  type cache (`src/wasm/physical/module-reservations.ts:473-499`, keyed by parameters and results) then returns the
  unit's type index. No new ledger call. One entry per exported target: two names of one function share it
  (`tests/issue-3518-native-string-value-consumer-execution.test.ts:205-215`). Start-up code and other units keep
  calling the unit directly, so a recursive exported function pays nothing.
- `__module_closed` traps (default of open question 2). A JavaScript host sees `WebAssembly.RuntimeError`; the top
  frame is `__module_closed`, or the entry after `-O4` inlines it (notes §2.10).
- A trap inside an ordinary export call leaves the module open (open question 5).

Soundness: on standalone the host reaches program code only through `__module_init` and entries. There are no
function imports and no exported table or memory; a function value reaches the host as a closure object, which it
cannot call. An entry passes only in state 2, and state 2 implies that every start-up unit returned, once.

**Exported bindings (slice 2).** On standalone and WASI an exported binding is published as a function that returns
its global's value; the global is no longer exported. The entry builder's read arm makes it, guarded when the module
enforces its life cycle and unguarded otherwise. The host reads the live value and has nothing to write. The rule is
`exportedBindingsReadOnly(policy)`, true when `policy.target` is not `host`, beside `moduleEnforcesStartup`.

**Which exports.** The program's exports. Not async callbacks: `__cb_<n>` come only from host frames
(`src/ir/program-physical-plan.ts:1032-1046`, `src/ir/program/prepared-async-frame-contracts.ts:108-109`), and if
one met a guarded module the presentation's callback join (`src/compiler/ir-program-presentation.ts:1172-1197`)
would fail the compile. The runtime's exports stay open, because they run no program code and harnesses read them
after a failed start-up (`scripts/test262-worker.mjs:2596-2628`, `tests/helpers/prepared-node-agreement.ts:84-110`):
`__stdout_prepare`, `__stdout_char`, `__js_value_unsupported_site`, and in property-read training mode
`__js2_pgo_read_count` and `__js2_pgo_read_sites_<digest>` (counters, `src/backend/wasmgc/program/inline-own-data-read.ts:196-227`).

| Target and start-up                                  | Life cycle                                      | Exported binding (slice 2)                                            |
| ---------------------------------------------------- | ----------------------------------------------- | --------------------------------------------------------------------- |
| standalone, deferred, with start-up code             | state, guarded `__module_init`, guarded entries | read function behind the state test                                   |
| standalone, Wasm start function, or no start-up code | the engine's; function exports unchanged        | read function, no test                                                |
| WASI                                                 | start-up code is refused today                  | read function, no test (today only `export var n: number;` gets here) |
| JavaScript host, linear backend                      | unchanged                                       | unchanged                                                             |

### 2. Where it lives

| File                                                                              | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Lines (estimate)                                                                                                                                                                       |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **new** `src/backend/wasmgc/program/module-boundary.ts` (clean, `backend-wasmgc`) | One concern, the physical shape of the host boundary: `reserveModuleBoundary` (state, `__module_closed`, entries, start-up function last), `fillModuleBoundary` (bodies; `defineStart` or the `__module_init` export), `moduleBoundaryReceipt`, and two readers, `startupAdapterCalls` and `boundaryEntryTarget`, which accept a body only in exactly the built shape. Plain data and ledger tokens, no IR types. The plain start-up function keeps today's name, reservation key and position, so a module without the guard keeps its bytes                                                                                                            | about 150                                                                                                                                                                              |
| `src/ir/program/startup.ts`                                                       | `moduleEnforcesStartup`; in slice 2 `exportedBindingsReadOnly`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 104 → about 110, then about 114                                                                                                                                                        |
| `src/ir/program-physical-plan.ts`                                                 | `PhysicalStartup` (`:183-187`) gains `guarded`, set in `planPhysicalStartup` (`:1123-1153`) from the predicate; `PhysicalExport` (`:176-181`) gains `canonicalBindingId`, set where `canonicalEntry` already resolves it (`:1288-1296`), because entries are reserved before the ABI map exists                                                                                                                                                                                                                                                                                                                                                          | 1,490 → 1,496-1,498                                                                                                                                                                    |
| `src/ir/program-consumer.ts`                                                      | `materializePhysicalProgram`: the start-up reservation (`:1356-1362`) becomes `reserveModuleBoundary`, step 5 (`:1440`) `fillModuleBoundary`; `fillStartupAdapter` (`:939-955`) is deleted; `publishPhysicalExports` publishes the entry where one exists and, in slice 2, a read function for each exported binding where `exportedBindingsReadOnly` holds; the owner test of step 6 (`:1457`) and `recordEmissionObservation` (`:739-777`) take the boundary's functions in place of the start-up function. `emittedStartupAdapterIndex` (`:410`, imported by 11 other files) becomes a one-line view of the one new accessor, `emittedModuleBoundary` | 1,485 → about 1,491; `materializePhysicalProgram` (288) does not grow; `recordEmissionObservation` keeps 8 parameters                                                                  |
| `src/compiler/ir-program-presentation.ts`                                         | asks `moduleEnforcesStartup` (and, in slice 2, `exportedBindingsReadOnly`) on the program's own policy rows and requires the guarded shape exactly then, so a consumer that forgot the guard fails the compile. `joinStartup`: the hand-written shape test (`:786-805`) becomes `startupAdapterCalls`. `checkAbiExports`: the function join (`:582-640`) and, in slice 2, the global join (`:531-581`) compare the source slot with `boundaryEntryTarget`, and the entry's signature with the target's                                                                                                                                                   | 1,437 (1,440 at `9dc213c3ba`: Session B's PR #8085 added 3 lines at `:931-941`, outside these functions) → 1,445-1,450; `checkAbiExports` (177) and `joinStartup` (107) stay under 300 |
| `scripts/ir-whole-program-replay.mjs`                                             | its function census (`:205-231`) counts the boundary's functions as one class                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | about +5                                                                                                                                                                               |
| `src/index.ts`                                                                    | the doc comment of `deferTopLevelInit` (`:995-1016`) states the contract, rewritten in place: the file has 1,625 lines and may not grow                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | ±0                                                                                                                                                                                     |
| `scripts/compiler-boundaries.json`                                                | a `files` row (`clean`, `backend-wasmgc`) and an `entries` row for the new module, as #7997 did for `module-field-reads.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | +2                                                                                                                                                                                     |

Why this place (final word: open question 4). `src/backend/wasmgc/program/` is where the inventory sends the
consumer's emission (`nextBoundary` of `src/ir/program-consumer.ts` in `scripts/compiler-boundaries.json`), and the
consumer already imports emission code from it (`program-consumer.ts:48,68,103`); the new file changes none of
Session B's files there (L12). Not `src/wasm/physical/`, the foundation that keeps program policy out (`nextBoundary`
of `program-physical-plan.ts`); not `resources/`, whose packs run no program code; not the layer root, which holds
only directories. The layer may not import the emitter (`src/emit/resolve-layout.ts`), so the readers return
function handles and the presentation keeps resolving them with `absoluteFuncIndex` (`:798`).

Reused: the reservation ledger (`reserveFunction`, `reserveGlobal`, `fillFunction`, `defineExport`, `defineStart`);
the reserve, fill, publish pattern of the resource packs (`src/backend/wasmgc/resources/native-string-output.ts`);
the named trap function (`src/backend/wasmgc/resources/native-dynamic-values.ts:373`); `canonicalEntry`.
Removed: the second copy of the start-up function's shape. After slice 1 it is written once and read once, in one
file, and a round-trip test ties the two. No budget grant: if a file would cross its budget, the PR moves code out
by concern. The host and linear routes also pass through `materializePhysicalProgram` (`:487-496`), so they build
their plain start-up function through the new module, with the bytes they have today.

### 3. Hazards

Tests carry each slice's allocator id (`<id>`, L1): `tests/issue-<id>-module-lifecycle.test.ts` (L) and
`tests/issue-<id>-module-boundary-shape.test.ts` (S) in slice 1, `tests/issue-<id>-exported-bindings.test.ts` (B) in
slice 2. One program per start-up outcome: a Prepared compile is slow.

| Hazard                                                                                                                                                                                                                 | Why the design holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Test                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Start-up throws midway, or traps (`function f(n) { return f(n + 1) + 1; } f(0);`)                                                                                                                                      | no handler; the state stays 1                                                                                                                                                                                                                                                                                                                                                                                                                                                                | L: every export and a second `__module_init` trap                                                                                                                                                                                                                                                                                                                                          |
| The host calls `__module_init` twice, or an export first                                                                                                                                                               | state 2 returns; state 0 is closed                                                                                                                                                                                                                                                                                                                                                                                                                                                           | L: Problem rows 1 and 2                                                                                                                                                                                                                                                                                                                                                                    |
| Start-up calls an exported function                                                                                                                                                                                    | the test is in the entry, not in the unit                                                                                                                                                                                                                                                                                                                                                                                                                                                    | L: `export function twice(x: number): number { return x * 2; } var seed = twice(21); export function read(): number { return seed; }`: `read()` returns 42 (`probe-boundary7`)                                                                                                                                                                                                             |
| An exported function called inside the module                                                                                                                                                                          | internal calls do not pass an entry                                                                                                                                                                                                                                                                                                                                                                                                                                                          | S: only boundary functions read or write the state (walk of every body); `entry.typeIdx === unit.typeIdx`; one function per unit name (`tests/issue-7984-receiver-paths.test.ts:123` finds one by name)                                                                                                                                                                                    |
| A unit loses its export, and an export is one way to declare a `ref.func` target                                                                                                                                       | closure targets are declared explicitly (`src/ir/program-native-invocation.ts:120-125`); the seal check (`src/wasm/physical/validate-module.ts:227-244`) fails the compile on a miss                                                                                                                                                                                                                                                                                                         | S: `export function two(): number { return 2; } var keep = two;` compiles and runs (`probe-boundary2`)                                                                                                                                                                                                                                                                                     |
| The passes over the finished standalone module (`finalizeInternalGcProgram`, `src/compiler.ts:1403-1409`) treat "named by an export or the start index" as external, and run only while every export has a scalar type | `internalGcCarriers` (`internal-gc-carriers.ts:30-56`) records public types by type index, and the entry has the unit's, a primitive signature (#7833); `planInvocationContext` (`invocation-context-plan.ts:56-64,110`) propagates the unit's needs to its caller, the entry; `receiverHelperSites` (`receiver-helper-sites.ts:119-135`) considers only functions with an `anyref` parameter                                                                                                | L compiles through the public entry, so the passes run; S: the next row's program keeps no `externref` parameter on head, as on base (7 `anyref`, 0 `externref` at `9f759c8dd0`; `argc-probe`), so the passes still run; Acorn: criterion 1.5; losing only the receiver layouts these passes build would cost 12.84 % of paired warm wall (Measurement)                                    |
| `invocation-context-plan.ts:118-119` keeps context fields ambient when an external function calls the argument reader directly; after slice 1 that caller is a unit behind an entry                                    | the entry, which is not an invocation adapter, calls the unit, so `:131-134` makes the same fields ambient; `:110` clears what the entry needs, which includes the unit's needs                                                                                                                                                                                                                                                                                                              | S: `var seed = 1; seed = seed + 1; export function f(a: number): number { return +arguments.length + seed; }` (start-up code, so an entry; scalar exports only, so the passes run): after `__module_init`, `f(5)` traps on base and head, as the reader does when no caller published a count (Node: 3; pre-existing; `argc-probe`). A change in that file is a request to Session B (L12) |
| `specializeModuleFields` (`module-field-reads.ts:43,65`, #7997) skips owners of exported globals, and slice 2 makes those globals private                                                                              | no effect: it runs only inside the passes over the finished module (`receiver-layout.ts:235`), which a non-scalar export keeps off (`internal-gc-carriers.ts:42,48`, `:17-19`); an object binding's read function returns `externref` and keeps them off, as its exported global does today (`closed-gate`: exported, 41 `externref` parameters stay; private, none), and a number binding is never a receiver. This corrects the information sent to Session B (comment 7748569220, item 6) | B, a behaviour test only: `export let table = { kind: 7 }; var spare = { kind: 9 }; export function isSeven(): number { return table.kind === 7 ? 1 : 0; } export function swap(): number { table = spare; return 1; }` gives 1, 1, 0 as Node on base and head (`probe-boundary6`)                                                                                                         |
| The module assigns an exported binding later                                                                                                                                                                           | the read function reads the storage                                                                                                                                                                                                                                                                                                                                                                                                                                                          | B: the value follows each assignment (`count = count + 1`, `wrap = null`)                                                                                                                                                                                                                                                                                                                  |
| Binaryen `-O4` merges or inlines boundary functions                                                                                                                                                                    | the test reads a mutable global that `__module_init` writes; `src/optimize.ts` passes neither `--traps-never-happen` nor `--ignore-implicit-traps`                                                                                                                                                                                                                                                                                                                                           | L: cases repeated on `optimizeBinaryAsync({ level: 4 })` output                                                                                                                                                                                                                                                                                                                            |
| A host-lane module changes                                                                                                                                                                                             | the predicate is false for target `host`                                                                                                                                                                                                                                                                                                                                                                                                                                                     | criterion 1.2; `tests/issue-3525-prepared-pipeline-presentation.test.ts:595-616` unchanged (it calls start-up twice on purpose)                                                                                                                                                                                                                                                            |

What #7985 may assume, by stage:

| #7985 rule                                     | At `9f759c8dd0`                                                                                                                                                                   | After slice 1                                                     | After slice 2                                                      |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------ |
| B1: start-up once, then exports                | only with the Wasm start function or no start-up code                                                                                                                             | also with a deferred start-up; #7985 asks `moduleEnforcesStartup` | same                                                               |
| B3: the host cannot change an exported binding | false for every exported binding global, `const` and #7833 function values included (rows 4, 4b)                                                                                  | same                                                              | true on standalone and WASI; #7985 asks `exportedBindingsReadOnly` |
| "export `f` is unit F"                         | only while the program never writes `f`: `export function f() { return 1; } f = function () { return 2; };` exports the unit, `f()` returns 1 (Node: 2; `probe-boundary`, row R7) | same                                                              | same; out of scope (open question 7)                               |

### 4. Acceptance criteria

Acorn's build on the PR's base and on its head (the `-O4` step fails rather than keep raw bytes):

```sh
node --max-old-space-size=8192 --import tsx tests/dogfood/acorn-prepared-standalone-corpus.mjs --out-dir <dir>
node --input-type=module --import tsx -e 'import { readFileSync as r, writeFileSync as w } from "node:fs";
import { optimizeBinaryAsync as o } from "./src/optimize.ts"; const x = await o(r(process.argv[1]), { level: 4 });
if (!x.optimized) throw new Error(x.warning); w(process.argv[2], x.binary);' <dir>/acorn.wasm <dir>/acorn.O4.wasm
node --max-old-space-size=8192 --import tsx tests/dogfood/acorn-prepared-standalone-corpus.mjs --wasm <dir>/acorn.O4.wasm --out-dir <dir>/O4
```

Slice 1:

1. `npm test -- tests/issue-<id>-module-lifecycle.test.ts tests/issue-<id>-module-boundary-shape.test.ts` passes.
   Copied onto the PR's base, the lifecycle file fails, and each failing assertion shows the Problem table's
   "today" value for rows 1 to 3. The shape file includes the predicate's table over 3 targets and 5 kinds.
2. Byte identity: `npx tsx scripts/prepared-byte-identity.mts > <side>.txt` on the PR's base and on its head;
   `diff` is empty for all 805 rows (none defers start-up). The equivalence gate is a behaviour check, not this one.
3. The first and the last command of the build each report 23 of 23 exact ASTs and 2 of 2 public API cases, raw
   and after `-O4` (Session B's verification step, `plan/issues/7981-prepared-receiver-layout.md:43`).
4. test262, ES5 edition, IR path: no verdict changes (the merge queue's gate; its standalone lane defers start-up,
   calls `__module_init` once and then `test`, so its rows run through the new boundary).
5. `pnpm -s census:entries <dir>/acorn.wasm --init __module_init --run parseSelf --expect 422 --tsv` (#7986 slice 1)
   on base and head: per warm parse the head's count is the base's plus 1; in module init it equals the base's.
   The PR reports functions, globals and bytes of `acorn.wasm` and `acorn.O4.wasm` against the base.
6. Timing, reported and not a gate (L3; criterion 5 is the gate). With #7986 slice 2:
   `pnpm -s benchmark:prepared --program acorn-self-parse --compiler <head> --base <base>`; before it, Session B's
   protocol (`plan/issues/7981-prepared-receiver-layout.md:43-52`) with `main=<base O4>`, `duplicate=<base O4>` and
   `candidate=<head O4>`: per lane the median of each block's two `cpu` samples (warm thread CPU), then medians over
   a group's 15 blocks and over the six groups. The PR reports the candidate's paired change beside the duplicate's
   (Session B's duplicates read +0.43 % and −0.37 %), and wall time, process CPU and the per-call cost of an entry.
7. Code quality: `node scripts/check-loc-budget.mjs && node scripts/check-func-budget.mjs` pass, and the PR adds
   no `loc-budget-allow` or `func-budget-allow` key; `npm run check:compiler-boundaries`,
   `npm run check:import-cycles` and `npm run -s check:dead-exports` pass; `rg -n "fillStartupAdapter" src` prints
   nothing; `joinStartup` holds no body shape test of its own; the adversarial review is recorded in the PR body.

Tests that change in slice 1: `tests/issue-3518-program-module-completion.test.ts:56` and
`tests/helpers/physical-completion-source-parity.mjs:125` (function counts).

Slice 2:

1. `npm test -- tests/issue-<id>-exported-bindings.test.ts` passes; copied onto the base, it fails with the "today"
   values of rows 4 and 4b. It includes the table of `exportedBindingsReadOnly` over the 3 targets.
2. Byte identity as in 1.2: every row whose base module exports a program global changes (`fixture-global-exports.mts`,
   committed by slice 1, L2; at `9f759c8dd0`: 54 and 270), and any other changed row exports a binding in its source
   (`fixture-census.mjs`; at `9f759c8dd0`: 188, 267-269 and 791, all refused there). The PR lists every changed row.
3. Criteria 1.3, 1.4 and 1.7 hold. The entry builder is one function with a call arm and a read arm and an optional
   state test; no second copy of an entry body exists.
4. No program that compiles today is refused (L9): `--wit` with an exported binding keeps today's refusal
   (`src/compiler/ir-program-presentation.ts:574-579`) and nothing else gains one.

Tests that change in slice 2: `tests/issue-7829-prepared-carrier-exports.test.ts` (export types, `.value`),
`tests/issue-7833-prepared-export-function-carrier.test.ts:53-54,71-72,80-81`,
`tests/issue-7354-vg-script-var-home.test.ts:175`, `tests/issue-3518-program-abi-seam.test.ts:438`,
`tests/helpers/physical-completion-source-parity.mjs:149-151`, `scripts/check-ir-retirement.ts:313-316,421-422`.

## Open questions

The project lead decides 1 to 3 (L7), the lead session 6 and 7; each has the plan's default, and slice 1 waits on none.

1. **Export shape of a binding: `exports.x()` or `exports.x.value`?** Default: the function. Slice 2 changes the
   public output of every `--target standalone` compile with an exported binding, the CLI default included (it
   does not defer start-up), and buys nothing measurable for #7682 (Acorn exports no binding); it is a correctness
   change for #7985. #7829 chose the global on purpose. Keeping `.value` would need a second global that the
   module writes at every assignment and never reads (its own slice); until then #7985 treats every exported
   binding's global as holding any host value.
2. **A second `__module_init` after a failed start-up: trap, or throw the first error again as an ES module does?**
   Default: trap. A start-up that ended in a trap has no error to throw again, and only a host that supplies the
   exception tag (`sharedExceptionTag`, `src/ir/program-consumer.ts:1217-1219`) can read a thrown payload. Throwing
   again would be a later change inside the start-up arm of `module-boundary.ts` only.
3. **Should the JavaScript host lane get the same life cycle?** Default: no. It would change that lane's bytes and
   the test that calls start-up twice there, for a lane that is being retired.
4. **Where does the new module live?** Default: `src/backend/wasmgc/program/module-boundary.ts` (§2); else `resources/`
   or the layer root. `3518-coordinator` decides, as owner of the consumer and the physical plan in the inventory.
5. **Does a trap inside an ordinary export call close the module?** Settled: no. The module stays open on the
   state that call left, and #7985 rule B2 assumes exactly this (kept under this number because #7985 cites it).
6. **The lead's decision D7 for #7985 says the host cannot change exported function and `const` bindings.** That
   holds only after slice 2 (Problem row 4; §3, "What #7985 may assume"). Default: replace the sentence with #7985's
   rule B3, any exported binding may hold a host value until slice 2, then `exportedBindingsReadOnly` answers.
7. **Who takes the reassigned exported function declaration (§3, last table row; review R7)?** Default: the lead
   files it as its own issue; neither slice changes it.
