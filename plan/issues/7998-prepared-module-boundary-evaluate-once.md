---
id: 7998
title: "Module boundary: start-up runs once, a failed start-up closes the module, the host cannot write exported bindings"
status: ready
created: 2026-12-15
updated: 2026-12-15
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

A compiled standalone module has three defects at its edge. Its start-up code can be run twice. After a start-up
that failed, its exported functions still run, on half-built data. And the host can overwrite an exported variable,
even a `const`, and the module then computes with the host's value. This change closes all three: start-up runs at
most once, a module whose start-up did not finish answers every call with an error, and the host can read an
exported variable but not change it. Nothing gets faster. The whole-program facts of #7985 assume exactly this edge
("start-up ran once, then exports are called"), so they are unsound until it holds.

## Problem

Terms. _Start-up_ is the top-level code of the program's files. With the compile option `deferTopLevelInit: true`
(a _deferred_ start-up) the module exports it as `__module_init` and the host calls it; without the option it is
the Wasm start function and the engine runs it during instantiation. A _unit_ is one compiled source function. A
_trap_ is a Wasm failure the module cannot catch (a stack overflow, a failed cast); the host sees an error.

This source, compiled on the Prepared path for `standalone` with a deferred start-up:

```ts
export const table = { kind: 7 };
export let other = { kind: 9 };
export function sameTable(): number { return table === other ? 1 : 0; }
```

becomes (names added; the real output is `plans/scratch/7998/c-problem.wat`):

```wat
(global $table (mut externref) (ref.null noextern))   ;; a const, yet mutable: start-up stores the object into it
(export "table" (global $table))                       ;; the storage itself is exported
(export "sameTable" (func $sameTable))                 ;; the unit itself is exported
(export "__module_init" (func $__module_init))
(func $__module_init (call $<module-init>))            ;; the calls and nothing else
```

| The host | Today | Probe (notes file) |
| --- | --- | --- |
| calls an export before `__module_init` | it runs: `count()` returns 1 | 2.2 |
| calls `__module_init` twice | start-up runs twice: `stillSame()` goes 1 → 0 | 1, case B |
| calls an export after a start-up that threw | it runs on half-built data: `kindIsSeven()` returns 0 | 1, case C |
| writes `table.value = other.value` | accepted; `sameTable()` goes 0 → 1 | 2.5 |

Why:

- The start-up function is one `call` per file and holds no state (`fillStartupAdapter`,
  `src/ir/program-consumer.ts:939-955`). The start-up policy does say `exactlyOnce: true`
  (`src/ir/module-init-plan.ts:172`), but nothing enforces it.
- An exported function is the unit's own slot (`publishPhysicalExports`, `src/ir/program-consumer.ts:1129-1154`).
  No test stands between the host and the unit. The one export that throws before start-up in the earlier probe does
  so by accident: it reads a property of an object that does not exist yet.
- An exported binding is the binding's own global, declared `mutable: true` whatever the declaration says
  (`src/ir/program-abi-contracts.ts:106-129`), because start-up code stores the value.
- Without the deferral the engine enforces the first three rows (start-up runs inside instantiation, and a failure
  leaves no instance). The fourth row holds in both modes.

The old pipeline has the same two start-up defects under `deferTopLevelInit` and exports no bindings (notes 2.3).
It stays as it is: the fix is in code only the Prepared path runs.

## Measurement

All on 2026-12-15, tree `c44cbb9c41`, Node v22.23.5 (not the 25.9.0 of the parent's tables). Files under
`plans/scratch/7998/`.

| What | Result | Source |
| --- | --- | --- |
| The two probes of the child brief, re-run | identical output to `68cde243` | `probe-deferred-init.c44cbb9c.out`, `probe-exported-global.c44cbb9c.out` |
| Exports that touch no object, called before start-up | run (3 of 4; the fourth reads a `let`) | `probe-prepared-states.out` |
| Host replaces a `const` object binding | module sees the replacement | `probe-host-write.out` |
| Target `wasi`, any program with start-up code | compile refuses ("startup adapter wasi-start-export is not materializable") | `probe-prepared-states.out`; `src/ir/program-physical-plan.ts:1144` |
| A start-up that would finish later (top-level `await`, an async export, a promise reaction) | compile refuses all three | `probe-async.out` |
| Who compiles with a deferred start-up | the test262 standalone lane, Acorn's corpus driver, the Prepared test helper; it is not a CLI flag | `scripts/test262-worker.mjs:1640-1643`, `tests/dogfood/acorn-prepared-standalone-corpus.mjs:235`, `tests/helpers/prepared-node-agreement.ts:42` |
| Export calls per timed Acorn parse | 1 | `tests/dogfood/acorn-prepared-standalone-corpus.mjs:199-203` |
| Cost of a state test in front of an export, per host call | 2.4 ns as written, 0.1 to 0.7 ns after `wasm-opt -O4` (**estimate**: a hand-written module, 10 million calls, median of 7, two runs each at load 0.9; four earlier runs under load gave 2.1 to 3.8 and 0.1 to 1.0) | `guard-cost.wat`, `guard-cost.rerun.out` |

There is no speed prize. The cost is one extra function entry per host call: for Acorn 1 on top of 21,797,346 per
warm parse (parent brief, census of `c44cbb9c41`). Slice 1 replaces the estimate with the paired Acorn timing and a
module-size figure.

## Implementation Plan

### What changes

**1. A module that the host starts enforces its own life cycle.** This applies when start-up is deferred, the
program has start-up code, and the target has no JavaScript embedder of ours (standalone, WASI). The module gets
one private `i32` global, the _state_: 0 fresh, 1 start-up running or not finished, 2 evaluated.

```
__module_init():                          the export; start-up units are entered only from here
  if state == 2: return
  if state != 0: __module_closed()
  state = 1
  call each start-up unit, in order
  state = 2

entry of an exported function f:          the export points here; f itself is no longer exported
  if state != 2: __module_closed()
  return f(arguments…)

__module_closed():
  unreachable                             a trap
```

- A second `__module_init` after a finished start-up does nothing, as an ES module is evaluated once.
- State 2 is written in one place, after the last start-up unit returned. A throw **or a trap** during start-up
  leaves 1, with no handler. That is the whole "failed" logic.
- An _entry_ is a new small function with the unit's signature. There is one per exported target: two export names
  of one function share it. Start-up code and other units keep calling `f` directly, so start-up may call an
  exported function and a recursive one pays nothing.
- `__module_closed` traps. A JavaScript host sees a thrown `WebAssembly.RuntimeError`. Its top frame is
  `__module_closed` as written, and the entry after `wasm-opt -O4`, which inlines the one-instruction function
  (`model.out`). A closed module stays closed: a later `__module_init` traps too (open question 2).

Soundness: the host reaches program code only through `__module_init` and entries. An entry passes only in
state 2, and state 2 implies every start-up unit returned. So program code entered from the host sees a completed
start-up, and start-up code ran exactly once. This is the boundary #7985 assumes.

**2. An exported binding is published as a function that returns its value.** On the same targets, `export let
count` becomes an exported function `count(): f64` whose body is `global.get $count` (behind the state test when
the module enforces its life cycle). The global is no longer exported. The host reads the live value and has
nothing to write. A function exported as its value (`export function wrap(o)`, #7833) is the same case.

**3. Which exports.** Every entry of the plan's export list: the entry file's exports and async callback exports.
The runtime's own exports (`__stdout_prepare`, `__stdout_char`, `__js_value_unsupported_site`) stay open: they run
no program code, the module only writes the last one, and harnesses read them after a failed start-up.

| Target and start-up | Life cycle | Exported binding |
| --- | --- | --- |
| standalone or WASI, deferred, with start-up code | state, guarded `__module_init`, entries | read function behind the state test |
| standalone or WASI, Wasm start function, or no start-up code | the engine's; function exports unchanged | read function |
| JavaScript host, and the linear backend (it runs under the host policy, notes 2.7) | unchanged | unchanged |

### Where it lives

The policy has an owner today: `src/ir/program/startup.ts`. The physical life cycle has none. The start-up
function is 17 lines inside the consumer (the module that fills the Wasm module from the prepared program), and the
presentation (the step that checks every export of the finished module against the source) re-derives its shape by
hand. The rule goes to the policy's owner. The construction gets its own module, because the consumer is 15 lines
under its size budget and is listed as migration debt.

| File | Change |
| --- | --- |
| **new** `src/wasm/physical/module-boundary.ts` (layer `wasm-physical`, about 150 lines) | One concern: the physical shape of the host boundary. `reserveModuleBoundary` (state, `__module_closed`, one entry per requested target, the start-up function last), `fillModuleBoundary` (bodies; publishes the start function or `__module_init`), `moduleBoundaryReceipt` (final indices), and two readers, `startupAdapterCalls` and `boundaryEntryTarget`. A reader accepts a body only if it has exactly the built shape and returns the function handles or the global it reaches. Takes ledger tokens and plain data, no IR types. |
| `src/ir/program/startup.ts` | New `moduleEnforcesStartup(policy)`: deferred export and target not `host`. The plan and the presentation both ask it. |
| `src/ir/program-physical-plan.ts` | `PhysicalStartup.adapter` (`:186`) gains `"guarded-export"`; `planPhysicalStartup` (`:1123-1152`) chooses it with the predicate, and its `__module_init` name-collision test (`:1147`) covers both exported kinds. `PhysicalExport` (`:176-181`) gains `canonicalBindingId`, set where `canonicalEntry` already resolves it (`:1288-1296`), because entries are reserved before the ABI map exists. |
| `src/ir/program-consumer.ts` | `materializePhysicalProgram`: the reservation at `:1356-1362` becomes `reserveModuleBoundary`; step 5 (`:1439-1441`) calls `fillModuleBoundary`; the owner test of step 6 (`:1457`) and `recordEmissionObservation` (`:739-777`) take the boundary's functions as their third owner class. `fillStartupAdapter` (`:939-955`) is deleted. `publishPhysicalExports` (`:1129-1154`) publishes the entry where one exists. `emittedStartupAdapterIndex` (`:410`) stays, 11 files import it; new accessor `emittedModuleBoundary`. |
| `src/compiler/ir-program-presentation.ts` | It asks `moduleEnforcesStartup` on the program's own policy rows and requires the guarded shape exactly then, so a consumer that forgot the guard fails the compile. `joinStartup`: the hand-written shape test (`:786-800`) becomes `startupAdapterCalls`. `checkAbiExports`: the function join (`:582-640`) and, in slice 2, the global join (`:531-581`) compare the source slot with `boundaryEntryTarget`, and the entry's signature with the target's. |
| `scripts/ir-whole-program-replay.mjs` | Its function census (`:206-232`: start-up function, support receipts, units) counts the boundary's functions as a fourth class. |
| `src/index.ts` | The doc comment of `deferTopLevelInit` (`:995-1017`) states the contract. Rewritten in place: the file is over the size threshold and may not grow. |
| `scripts/compiler-boundaries.json` | One `files` row for the new module (`clean`, `wasm-physical`). |

Reused: the reservation ledger (`PhysicalModuleReservations`: `reserveFunction`, `reserveGlobal`, `fillFunction`,
`fillGlobal`, `defineExport`, `defineStart`); the reserve, fill, publish pattern of the resource packs
(`src/backend/wasmgc/resources/native-string-output.ts`); the named trap function
(`src/backend/wasmgc/resources/native-dynamic-values.ts:373`); `canonicalEntry`; `absoluteFuncIndex`, which the
presentation keeps calling on the handles a reader returns (`:798`), because the new layer may not import the emitter.

Removed: the second copy of the start-up function's shape. After the change the shape is written once (the
builder) and read once (the reader), in one file, and a round-trip test ties them.

Layering: no analysis, front end, legalization or lowering code changes. Plan data stays in `ir-program`, the
construction is `wasm-physical`, the consumer and the presentation call it. The boundary is reserved after every
unit and runtime function, so none of them changes its index; only the start-up function moves, and it stays last.

### Soundness

A hand-written model of the shape was run as written and after `wasm-opt -O4`, for a start-up that completes, one
that throws and one that traps (`model.wat.tpl`, `model.out`); it behaves as the rows below say.

| A program or host that breaks a naive version | Why this design holds | Test (in `tests/issue-7998-*.test.ts`) |
| --- | --- | --- |
| Start-up traps: `function f(n) { return f(n + 1) + 1; } f(0);` at top level | no handler is involved; the state stays 1 | lifecycle: "a start-up that traps closes the module" |
| Start-up throws midway (case C) | same | lifecycle: every export and a second `__module_init` trap; control: on main `kindIsSeven()` returns 0 |
| Host calls `__module_init` twice (case B) | state 2 returns | lifecycle: `stillSame()` stays 1; control: 0 on main |
| Host calls an export first | state 0 is closed | lifecycle: `remember()` traps; control: returns 1 on main |
| Start-up calls an exported function: `export function twice(x) { return x * 2; } var seed = twice(21);` | the test is in the entry, not in `twice` | lifecycle: `read()` is 42 after start-up |
| A recursive exported function | internal calls do not pass an entry | shape: only boundary functions read or write the state global (walk of every body) |
| Start-up returns before it is finished (top-level `await`) | not compilable on this path today (`probe-async.out`); when it is admitted, the write of state 2 moves to the completion of the start-up frame | lifecycle: the three sources of the probe are still refused |
| A harness reads the runtime's exports after a failed start-up (`scripts/test262-worker.mjs:2596-2628`, `tests/helpers/prepared-node-agreement.ts:100-107`) | they are not program exports | lifecycle: text printed before the throw is still delivered; `__js_value_unsupported_site` is readable |
| A function value reaches the host and is called around the entry | on these targets a function value is a closure object, not a Wasm function, and no table is exported | bindings: `typeof exports.wrap()` is not `"function"`; export kinds are functions and write-only globals |
| A unit loses its export, and an export is one of the ways Wasm lets `ref.func` name a function | closure targets are declared explicitly, exported or not (`src/ir/program-native-invocation.ts:120-125`); the ledger checks every `ref.func` at seal (`src/wasm/physical/validate-module.ts:227-244`), so a miss fails the compile | shape: `export function two(): number { return 2; } var keep = two;` compiles, validates and runs |
| Two export names for one function (`tests/issue-3518-native-string-value-consumer-execution.test.ts:211-215` requires one descriptor) | one entry per target | that test, unchanged |
| Host replaces a `const` binding (notes 2.5) | no program storage is exported | bindings: no exported global is read by any function (walk of every body); `sameTable()` stays 0 |
| The module assigns an exported binding later (`count = count + 1`, `wrap = null`) | the read function reads the storage | bindings: the value follows each assignment |
| Binaryen `-O4` inlines or merges boundary functions | the test reads a mutable global that `__module_init` writes | lifecycle cases repeated on an optimised build |
| The passes that rewrite the finished standalone module assume a closed module (`internalGcCarriers`, the invocation-context lift, the receiver layout) | they take "named by an export or the start index" as external (`src/backend/wasmgc/program/internal-gc-carriers.ts:30-56`, `invocation-context-plan.ts:56-64`, `receiver-helper-sites.ts:126-134`); an entry is that by construction and has the unit's signature, so the same modules stay eligible (notes 2.13) | the lifecycle tests compile through the public entry, so these passes run; Acorn timing |
| A tool finds a unit by name (`tests/issue-7984-receiver-paths.test.ts:129`) | entries get their own names | shape: exactly one function carries each unit's name |
| The JavaScript host lane changes | `guarded-export` is never planned for target `host` | `tests/issue-3525-prepared-pipeline-presentation.test.ts:595-616` unchanged (it calls start-up twice on purpose); equivalence gate |

### Slices

One PR. If question 1 is still open when slice 1 is ready, slice 1 lands alone under this issue and slice 2 gets
its own issue.

**Slice 1: start-up runs once, a failed start-up closes the module.** Startable today; needs no decision.

- `module-boundary.ts` with the start-up function (plain and guarded), the state, `__module_closed`, entries that
  call a function, and both readers; the plan, consumer, presentation and script changes above.
- Result: rows 1 to 3 of the Problem table change. #7985 may then rely on "start-up ran once and finished before
  any export runs". Host modules, and standalone modules without a deferred start-up, keep their bytes.
- Measured in the PR: paired Acorn timing against main (`tests/dogfood/acorn-prepared-paired.mjs`), the function
  entry census, module size before and after, the per-call cost on compiler output.
- New tests: `tests/issue-7998-module-lifecycle.test.ts`, `tests/issue-7998-module-boundary-shape.test.ts`, with
  one program per start-up outcome (a Prepared compile is slow). Tests that pin today's function count and change:
  `tests/issue-3518-program-module-completion.test.ts:56`, `tests/helpers/physical-completion-source-parity.mjs:125`.

**Slice 2: exported bindings become read functions.** After slice 1; needs open question 1 answered.

- `module-boundary.ts`: entries that read a global (the second arm of the same builder and reader). The plan
  records once how exported bindings are published (their storage on the host target, a read function elsewhere),
  by a second predicate next to `moduleEnforcesStartup`; `publishPhysicalExports` and the presentation's global
  join follow it.
- Result: row 4 changes; the public shape of an exported binding on standalone changes from `exports.x.value` to
  `exports.x()`. #7985 may then rely on "only the module writes its globals".
- New test: `tests/issue-7998-exported-bindings.test.ts`. Tests that pin the global shape and change:
  `tests/issue-7829-prepared-carrier-exports.test.ts` (export types, `.value`),
  `tests/issue-7833-prepared-export-function-carrier.test.ts:53-54,72,81`,
  `tests/issue-7354-vg-script-var-home.test.ts:175`, `tests/issue-3518-program-abi-seam.test.ts:438`,
  `tests/helpers/physical-completion-source-parity.mjs:149-151`, `scripts/check-ir-retirement.ts:315,422`.

### Acceptance criteria

Correctness:

- The new tests pass, and each control fails on main `c44cbb9c41` with the value the Problem table shows.
- `tests/dogfood/acorn-prepared-standalone-corpus.mjs`: 23 of 23 exact ASTs and 2 of 2 public API cases, on the raw
  module and after `-O4`.
- test262, ES5 edition, IR path: no test changes its verdict (the merge-queue gate).
- JavaScript-environment output byte-identical (equivalence gate); the host test named above is not edited.
- After slice 1, a standalone module compiled without the deferral has the bytes it has on main.

Performance (a guard against a regression, not a gain):

- Paired Acorn timing within the noise of main; the function entry census grows by the number of host calls (1 per
  parse). This also shows that the closed-module passes still apply: `internalGcCarriers` switches itself off for
  a module with an export that is not scalar, and Acorn would slow down at once.
- The per-call cost of an entry, measured on compiler output, is reported in the PR.

Code quality:

- No file crosses 1,500 lines and no function 300, without a `loc-budget-allow` or `func-budget-allow` grant.
  `materializePhysicalProgram` (288 lines today) does not grow.
- The start-up function's shape exists in one module. `fillStartupAdapter` and the presentation's shape test at
  `:786-800` are gone.
- One builder with two arms (call, read) and an optional state test; no separate guarded and unguarded copies.
- The adversarial review required for IR-path changes is recorded in the PR.

## Open questions

1. **May an exported binding change its shape on standalone from a `WebAssembly.Global` to a function?** #7829 chose
   the global on purpose ("an export is the binding's own storage"). The alternative that keeps `exports.x.value`
   is a second global the module writes at every assignment and never reads; it costs a mirrored store in the
   lowering and leaves a cell the host can write without effect (notes 6.2). The plan takes the function. Who: the
   project lead, as owner of the #7829 export presentation.
2. **A second `__module_init` after a failed start-up: trap, or throw the first error again as an ES module does?**
   The plan traps, because a start-up that ended in a trap has no error to throw again, and a standalone host
   cannot read the payload (the module exports no exception tag). Who: the project lead.
3. **Should the JavaScript host lane get the same life cycle?** It would change that lane's bytes and the test that
   calls start-up twice there. The plan says no. Who: the project lead.
4. **WASI start-up on the Prepared path does not exist yet** (`src/ir/program-physical-plan.ts:1144`). Whoever adds
   it builds the start-up function through `module-boundary.ts`, so it is guarded from its first day. Who: the owner
   of the physical setup plan (`3518-coordinator` in `scripts/compiler-boundaries.json`).
5. **Should a trap inside an ordinary export call also close the module?** Not in this plan: the module stays
   open on whatever state that call left, as today (`invocation-context-plan.ts:107-110` already reckons with it).
   Facts that do not depend on the order of events are unaffected. Who: the author of #7985, if a fact there needs
   "an export call that started also finished".
