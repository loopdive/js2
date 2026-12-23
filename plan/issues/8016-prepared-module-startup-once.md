---
id: 8016
title: "Prepared module boundary, slice 1: start-up runs once, a failed start-up closes the module"
status: done
created: 2026-12-15
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: medium
reasoning_effort: max
task_type: bugfix
area: compiler
sprint: current
goal: performance
parent: 7998
related: [7998, 7985, 7682]
assignee: "ttraenkler/claude-perf"
import-cycles-allow:
  - ir->backend: 27 # 2026-12-23 (#8016): +1 edge over main's 26, src/ir/prepared-program/program-consumer.ts -> src/backend/wasmgc/program/module-boundary.ts, the place #7998 section 2 gives the boundary (open question 4); the consumer already imports its other emission modules from that directory, and no strongly connected component grows
---

# #8016 — Prepared module boundary, slice 1: start-up runs once, a failed start-up closes the module

Slice 1 of [#7998](7998-prepared-module-boundary-evaluate-once.md), which holds the design, the hazards and the
acceptance criteria. This file records what was built and what it measured.

## Problem

A standalone module compiled on the Prepared whole-program path with `deferTopLevelInit: true` exports its start-up
as `__module_init` for the host to call (the test262 standalone lane, Acorn's corpus driver and the Prepared test
helpers compile this way). Nothing in the module enforced "start-up once, then exports". Observed on base
`0479032d55` with `tests/issue-8016-module-lifecycle.test.ts` copied onto it (#7998 Problem rows 1 to 3):

| The host                                               | Base                                                             | Head                                                      |
| ------------------------------------------------------ | ---------------------------------------------------------------- | --------------------------------------------------------- |
| calls an export before `__module_init`                 | it runs: `count()` returns 1                                     | traps (`RuntimeError: unreachable`)                       |
| calls `__module_init` twice                            | start-up runs again: `stillSame()` returns 0, `count()` 11 again | the second call returns; `stillSame()` 1, `count()` 12    |
| calls an export after a start-up that threw or trapped | it runs on half-built data: `kindIsSeven()` returns 0            | traps, and so does every later `__module_init` and export |

## Implementation Plan

The design is #7998 section 1, unchanged. The module keeps its own life cycle exactly when
`moduleEnforcesStartup(policy)` holds: a no-host target (standalone, WASI) whose start-up the host calls as an export.
Such a module gets a private `i32` state global (0 fresh, 1 started or failed, 2 evaluated), a guarded
`__module_init`, `__module_closed` (`unreachable`), and one entry per exported unit that tests the state and calls the
unit. Program code, start-up included, calls units directly. The runtime's exports stay open. Any other module keeps
its single plain start-up function under the old key, name and position, so its bytes do not change.

### As built

| File                                                                        | Change                                                                                                                                                                                                                                                                                                  | Lines                                                               |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| new `src/backend/wasmgc/program/module-boundary.ts` (clean, backend-wasmgc) | `reserveModuleBoundary`, `fillModuleBoundary`, `moduleBoundaryReceipt`, `exportedThrough`; the readers `startupAdapterCalls` and `boundaryEntryTarget` rebuild a body from the functions it calls with the same writers and accept it only when the instructions match (an entry also only with its unit's function type); `moduleGuardHolds` checks the guard itself                                                     | 278                                                                 |
| `src/ir/program/startup.ts`                                                 | `moduleEnforcesStartup`                                                                                                                                                                                                                                                                                 | 104 → 112                                                           |
| `src/ir/prepared-program/program-physical-plan.ts`                                           | `PhysicalStartup.guarded` (set in `planPhysicalStartup`), `PhysicalExport.canonicalBindingId` (set where `canonicalEntry` resolves it, and for async callbacks)                                                                                                                                         | 1,490 → 1,498                                                       |
| `src/ir/prepared-program/program-consumer.ts`                                                | `reserveProgramBoundary` replaces the start-up reservation; `fillStartupAdapter` is deleted; `publishPhysicalExports` publishes the entry where one exists; step 6 and `recordEmissionObservation` take the boundary's functions; `emittedModuleBoundary`, and `emittedStartupAdapterIndex` as its view | after the merge with main 1,431 → 1,449; `materializePhysicalProgram` 295 → 292               |
| `src/compiler/ir-program-presentation.ts`                                   | `joinStartup` requires the guard exactly when a start-up row's policy enforces it and reads the start-up body with `startupAdapterCalls` (its own shape test is gone); `checkAbiExports` accepts an export of a unit only through that unit's entry of the same type in a guarded module                | 1,440 → 1,456; `joinStartup` 107 → 106, `checkAbiExports` 178 → 179 |
| `scripts/ir-whole-program-replay.mjs`                                       | the census counts the boundary's functions as one class; the report adds `boundaryFunctions`                                                                                                                                                                                                            | +6                                                                  |
| `src/index.ts`                                                              | the doc comment of `deferTopLevelInit` states the contract, rewritten in place                                                                                                                                                                                                                          | 1,625 → 1,619                                                       |
| `scripts/compiler-boundaries.json`                                          | `entries` and `files` rows for the new module (`clean`, `backend-wasmgc`)                                                                                                                                                                                                                               | +2 rows                                                             |
| tests                                                                       | new `tests/issue-8016-module-lifecycle.test.ts` (L) and `tests/issue-8016-module-boundary-shape.test.ts` (S); `compileDeferredModule` in `tests/helpers/prepared-node-agreement.ts`, shared by both; the two function counts the plan lists                                                             |                                                                     |

Defaults taken for #7998's open questions 2 to 5: a second `__module_init` after a failed start-up traps (2); the
JS-host lane is unchanged (3); the file is where section 2 places it (4); a trap inside an ordinary export call
leaves the module open (5).

### What moved since the plan

The plan cites main `9f759c8dd0`; this branch starts at `0479032d55`.

- Of the section 2 files only `src/compiler/ir-program-presentation.ts` changed in between (+4 −1 at `:928-941`,
  inside `prepareIrProgramPresentation`, after `joinStartup`), so every section 2 citation held; only the callback
  join moved, from `:1172-1197` to `:1175-1200`. `scripts/compiler-boundaries.json` also changed (+41 lines, none in rows this plan touches).
- The readers return physical indices, not handles. `src/wasm/physical/validate-module.ts` exports
  `physicalFunctionIndex` (layer wasm-physical, already used by `internal-gc-carriers.ts` and
  `invocation-context-plan.ts`), so the backend layer can resolve handles itself. The presentation therefore drops
  `absoluteFuncIndex` and its import of `src/emit/resolve-layout.ts` instead of keeping them (plan section 2, "Why
  this place").
- The readers compare bodies with `capturePhysicalDataSnapshot` and `matchesPhysicalDataSnapshot`
  (`src/wasm/physical/data-snapshot.ts`), the contract the ledger uses for filled bodies, rather than
  `preparedIrDataMismatch` (`src/ir/program/data.ts`), which would add a `backend->ir` edge.
- The receipt carries every boundary function index (`functions`), which the replay census reads.
- The failure "start-up units without an invocation adapter" moved from `fillStartupAdapter` into
  `reserveProgramBoundary`; `reserveModuleBoundary` takes at least one start-up unit.
- `module-boundary.ts` has 282 lines, not about 150: its header draws the three bodies, the writers serve as the
  readers' templates, and `moduleGuardHolds` (review round 1) checks the state global and `__module_closed`.
- Import cycles: `ir->backend` goes from 27 to 28 two-way edges, from the consumer's import of the new module where
  section 2 places it. This is a deviation from the plan, whose criterion 1.7 expected `check:import-cycles` to pass
  without a grant (section 2 assumed the consumer's existing backend imports already formed that edge). The
  frontmatter grants it; no strongly connected component grows. Measured against base `0479032d55`; it is re-measured
  when the branch merges main. No `loc-budget-allow` or `func-budget-allow` key.
- The plan's L2 probe sources are committed in `plan/notes/7682-acorn/7998/`, each with its `.9f759c8d.out` output
  from main `9f759c8dd0`: `probe-boundary.mjs` and `probe-boundary2.mjs` to `probe-boundary7.mjs`,
  `acorn-exports.mjs`, `problem-wat.mjs` (revision pass); `closed-gate.mjs` (check pass); `argc-probe.mjs`,
  `fixture-census.mjs` and `fixture-global-exports.mts` (polish pass, the script slice 2 criterion 2 uses). The
  check pass's `fixture-census.mjs` is the polish copy minus its two header lines, so only the polish copy is
  committed. Notes §2.3, §2.4, §2.9 and §2.10 are in `plan/notes/7682-acorn/7998.notes.md` on the #7682 branch.

## Results

Measured on 2026-12-16 (test262 and gates on 2026-12-21) on this branch before it merged main, against its base `0479032d55` checked out in a second
worktree. Node v22.23.5 unless a line names another. This section's own probe scripts and raw outputs stay in the worktree's
`.tmp/`; the plan's probes are committed (see "What moved since the plan"). Review round 1 (2026-12-21) re-ran
sections 1, 2, 3 (raw build), 5 and 7 and the replay census (section 8) on its head.

### 1. The two new test files

```sh
node25/bin/node node_modules/vitest/vitest.mjs run tests/issue-8016-module-lifecycle.test.ts tests/issue-8016-module-boundary-shape.test.ts
```

Node v25.9.0: `Test Files 2 passed (2)`, `Tests 11 passed (11)`. The default node v22.23.5, same command: 11 of 11.

Round 1 (2026-12-21), default node, with `tests/issue-3518-program-module-completion.test.ts` and
`tests/issue-7363-called-module-init.test.ts`: `Test Files 4 passed (4)`, `Tests 26 passed (26)`. The shape file
now has 7 tests: the new one mutates the state global (starts evaluated, immutable, `i64`), empties
`__module_closed`, exports either of them, and adds a state write to the entry; `moduleGuardHolds` refuses each. An
entry of another type than its unit is refused by `boundaryEntryTarget`.

The lifecycle file, copied onto the base with `deferredModuleOptions`: `Tests 4 failed | 1 passed (5)`. The test that
passes is open question 5 (a trap inside an export call leaves the module open), which holds before and after. Each
failure shows the Problem table's "today" value, on the raw build first:

| Test                   | First failing assertion on the base                  |
| ---------------------- | ---------------------------------------------------- |
| row 1                  | `raw: expected 1 to be 'RuntimeError: unreachable'`  |
| row 2                  | `raw: expected [ +0, 11 ] to deeply equal [ 1, 12 ]` |
| row 3, start-up throws | `raw: expected +0 to be 'RuntimeError: unreachable'` |
| row 3, start-up traps  | `raw: expected +0 to be 'RuntimeError: unreachable'` |

### 2. Byte identity

`npx tsx scripts/prepared-byte-identity.mts > <side>.txt` in both trees: 805 rows on each side (753 binaries, 51
refusals, 1 throw, the same rows), and `diff base.txt head.txt` prints nothing. Round 1 head against the earlier head: same 805 rows, `diff` empty.

JS environment and Linear: a probe compiled 5 programs (no start-up; start-up with exports; start-up only; an exported
object; a start-up that throws) in 8 lanes and printed size and SHA-256 per binary, or the refusal. The lanes: the
ordinary pipeline's JS-host and Linear targets, and the Prepared front door with a host target, each with and without
`deferTopLevelInit`. The 40 rows are identical on base and head, and on the round 1 head.

### 3. Acorn

The plan's three build commands (section 4), on the base and on the head:

| Step                                   | Base                                     | Head                                     |
| -------------------------------------- | ---------------------------------------- | ---------------------------------------- |
| corpus driver, raw compile and run     | 23/23 exact ASTs, 2/2 public API matches | 23/23 exact ASTs, 2/2 public API matches |
| `optimizeBinaryAsync(…, { level: 4 })` | optimized                                | optimized                                |
| corpus driver, `--wasm acorn.O4.wasm`  | 23/23 exact ASTs, 2/2 public API matches | 23/23 exact ASTs, 2/2 public API matches |

On the head, `node --import tsx tests/dogfood/acorn-prepared-walls.mjs --self-parse --form script --json`: 865
checks, compiled, 0 abort bodies, run completed with 0 imports. `--form module`: 865 checks, compiled, 0 abort bodies, run completed with 0 imports.

Round 1 head, corpus driver raw: 23/23 exact ASTs, 2/2 public API matches; `acorn.wasm` has SHA-256 `12d14498…`,
the same bytes as the earlier head, so `moduleGuardHolds` accepts Acorn's guard and the review's fixes change no
emitted byte. These compiles do not defer start-up (the module runs it from the Wasm start function), so they check that the
unguarded path is unchanged.

### 4. test262, ES5, IR path, standalone lane

The merge queue's lane settings (`TEST262_COMPILER_PATH=ir`, `TEST262_TARGET=standalone`, honest oracle, QuickJS
eval engine), driven by `tests/test262-chunk-dynamic.test.ts` with `TEST262_PATH_FILTER_FILE`, on the base and on the
head (2026-12-21). The standalone lane compiles every script test with `deferTopLevelInit`
(`tests/test262-runner.ts:4271`), so every test runs through the guarded boundary on the head.

The subset: 419 of the edition's 3,563 files (the list from `scripts/test262-edition-scope.ts paths --editions
current`), every 12th file under `built-ins/Object` and every 4th under `language/statements`. A scoped run, not the
whole edition.

| Side              | pass | fail | compile_error | Total |
| ----------------- | ---: | ---: | ------------: | ----: |
| base `0479032d55` |  356 |   23 |            40 |   419 |
| head              |  356 |   23 |            40 |   419 |

Per test: 0 of 419 verdicts differ.

### 5. Census of a warm parse

`pnpm -s census:entries` (#8014) is not on main yet, so the count comes from the lead's census script of #7682
(`census.sh <acorn.wasm> <work-dir> <prefix> <label>`, scratch in the #7814 worktree). Its step 1 instruments only
function entries and runs `__module_init` once, 3 warm-up `parseSelf()` calls and 5 measured ones; every measured parse
must return 422 and repeat the same counters.

| Function entries (raw `acorn.wasm`) | Base `0479032d55` |       Head | Change |
| ----------------------------------- | ----------------: | ---------: | -----: |
| `__module_init`                     |           346,394 |    346,394 |      0 |
| first parse                         |        18,338,324 | 18,338,325 |     +1 |
| each warm parse (8 of 8 the same)   |        18,331,373 | 18,331,374 |     +1 |
| distinct functions in a warm parse  |               599 |        600 |     +1 |

Round 1 head, with #8014's tool (`node scripts/wasm-entry-census.mjs acorn.wasm --init __module_init --run parseSelf
--expect 422 --tsv` from the #8014 worktree, Node v25.9.0): `total 18331374 entries in 600 functions`, the head's
figures above.

The +1 is `parseSelf`'s entry. The census's full instrumentation (steps 2 to 5, exit 0 on both sides) agrees: per warm
parse, executed direct calls 18,215,351 → 18,215,352, executed call sites 7,806 → 7,807; static call sites 95,613 →
95,688 (+75: two per entry, one in the guarded `__module_init`); calls through `call_ref`, allocations, returns and
throws unchanged.

| Module          | Base: bytes / functions / globals | Head: bytes / functions / globals | Change              |
| --------------- | --------------------------------- | --------------------------------- | ------------------- |
| `acorn.wasm`    | 3,003,665 / 1,431 / 6,618         | 3,005,082 / 1,469 / 6,619         | +1,417 B / +38 / +1 |
| `acorn.O4.wasm` | 2,935,525 / 879 / 6,560           | 2,935,929 / 879 / 6,561           | +404 B / 0 / +1     |

The 38 functions are 37 entries and `__module_closed`; both modules export the same 41 names and import nothing.
After `-O4` the function count is equal: in the head's `-O4` module the export `parseSelf` begins with the state test,
`__module_closed` inlined as `unreachable`, and continues with the unit's inlined body.

### 6. Timing (reported, not a gate)

Session B's protocol (`plan/issues/7981-prepared-receiver-layout.md:43-52`) with `main` = base `-O4`, `duplicate` =
base `-O4`, `candidate` = head `-O4`: six groups (the lane order rotated by 0, 1 and 2, each forward and reverse), 20
warm-ups, 15 blocks of two parses per lane, `tests/dogfood/acorn-prepared-paired.mjs` under Node v25.9.0 with
`--experimental-wasm-custom-descriptors --experimental-wasm-stringref`. The box was shared: load average 13 to 20 on 4
cores, with this branch's test262 run beside it.

| Median over the 6 groups   |      main | duplicate | candidate | Candidate, paired   | Duplicate against main |
| -------------------------- | --------: | --------: | --------: | ------------------- | ---------------------- |
| warm thread CPU per parse  |  69.96 ms |  69.66 ms |  69.92 ms | −0.35 % (−0.244 ms) | +0.03 %                |
| warm wall time per parse   | 137.84 ms | 125.87 ms | 131.72 ms | −1.05 %             | +1.40 %                |
| warm process CPU per parse |  73.03 ms |  72.94 ms |  73.59 ms | −0.15 %             | +0.42 %                |

Per group, thread CPU: the candidate's paired change is −2.25, −0.10, −0.56, +1.39, −0.68 and −0.14 %; the duplicate's
is −1.79, −2.18, −0.14, +3.18, +3.47 and +0.19 %. The head adds one function entry to 18,331,373 per parse (section 5);
this run cannot resolve the cost of that call, which is far inside the duplicate's spread. Module compile, init and
first parse (medians: 50 to 59 ms, 92 to 109 ms, 1,445 to 1,586 ms) show the same noise. `pnpm -s benchmark:prepared`
(#7986 slice 2) does not exist yet and was not run.

### 7. Code quality

Run on 2026-12-21, base `merge-base(origin)` = `0479032d55`:

| Command                                          | Result                                                               |
| ------------------------------------------------ | -------------------------------------------------------------------- |
| `node scripts/check-loc-budget.mjs`              | OK, 6 changed src files, net +255 LOC, no unallowed growth           |
| `node scripts/check-func-budget.mjs`             | OK                                                                   |
| `node scripts/check-coercion-sites.mjs`          | OK                                                                   |
| `npm run -s check:oracle-ratchet`                | OK                                                                   |
| `npm run -s check:dead-exports`                  | exit 0 (its advisory moved-runtime FAIL line prints on the base too) |
| `npm run -s check:import-cycles`                 | OK with the granted `ir->backend` 27 → 28                            |
| `npm run -s check:compiler-boundaries:inventory` | exit 0, `inventory-valid-architecture-incomplete`, no errors         |
| `rg -n "fillStartupAdapter" src`                 | no match                                                             |

Round 1 head (2026-12-21): the five budget and ratchet gates OK; `check:import-cycles` OK with the same grant
(27 → 28); `check:compiler-boundaries:inventory` exit 0; `npm run -s lint` and `npm run -s typecheck` exit 0.
`src/ir/program-consumer.ts` has 1,500 lines, at the god-file threshold (`> 1500` fails).

No `loc-budget-allow` or `func-budget-allow` key. Against current main (`LOC_GATE_BASE=$(git rev-parse origin/main)`)
both budget gates fail on hundreds of files this branch does not touch, because the branch has not merged main; that
check means nothing until it does.

### 8. Replay census

The replay tests (`tests/issue-3518-program-codec-replay.test.ts`, `tests/issue-3527-emitted-support-receipts.test.ts`)
fail 6 rows on the base and the head alike (the fresh process loads source frontend modules), so the script's new
boundary census was run by hand on 2026-12-21 (round 1 head): `liveStartupFiles` prepared with
`deferTopLevelInit: true`, encoded, and replayed for `wasmgc`/`standalone` with the calls `__module_init()` then
`read()`.

`node --import tsx scripts/ir-whole-program-replay.mjs encoded.json oracle.json`: `moduleFunctions 6`,
`emittedUnits 3`, `projectionUnits 3`, `startupAdapterIndex 5`, `boundaryFunctions [3, 4, 5]` (`__module_closed`,
`read:entry`, `__module_init`), `supportFunctions []`; no overlap failure and no owned-function failure (3 owned
functions, 3 receipts); `read()` = 132 as expected. Exit 1 for two reasons outside this change: the oracle has no
`undefined` value for `__module_init()`'s result, and the pre-existing frontend-module census. Without the
`__module_init()` call the run reports `threw: RuntimeError: unreachable`: the replay never runs start-up, and a
guarded export called before it traps.

### 9. Merge with main (2026-12-23)

Sections 1 to 8 were measured before the branch merged main; this section is the head merged with `150b81f6e0`. Two
later merges the same day (`5e87418923`, `265d66c019`) each had one small conflict in `program-consumer.ts` and gave the
same gate and byte results (762 binaries); Acorn was not measured again.

Conflicts were resolved on main's structure (`src/ir/prepared-program/`), with the mechanism above put back in it. What
changed beyond that:

- `importCount` is exported from `src/wasm/physical/validate-module.ts`. The copy in `module-boundary.ts` and
  `functionImportCount` in the presentation are gone.
- `joinStartup` asks `moduleGuardHolds` only while the Prepared self-checks are on (`preparedValidationEnabled`). It
  walks every function, and it can only find a fault of the compiler itself. The walk visits a shared body once.
- `program-consumer.ts` has 1,449 lines (main 1,431), under the 1,500 threshold, because main made it smaller in the meantime.
  Nothing had to move out of it.
- The import-cycle grant is 27 instead of 28: main is at 26 two-way `ir->backend` edges.

Two tests outside this branch pinned the old contract and now state the new one:
`tests/issue-3525-prepared-pipeline-presentation.test.ts` (a deferred WasmGC start-up ran twice, and `read()` answered
before it; since main runs the Linear rows as standalone, they are guarded alike) and `tests/issue-7354-x-dynamic-throw.test.ts` (an export read a dependency's
uninitialized `const` before start-up; the read now happens during start-up, through an import cycle).

| Check | Result |
| --- | --- |
| byte identity, `scripts/prepared-byte-identity.mts` | 805 rows (761 binaries), identical to main |
| byte identity, 22 small programs in the lanes that do not defer or are not guarded | identical: Prepared standalone 20 binaries, WASI 6, Linear 11, WASI and Linear deferred 6 and 8 (the other rows refuse alike on both sides); public `compile` for standalone, WASI and Linear (standalone and Linear also deferred) identical |
| the same programs, Prepared standalone with a deferred start-up | the 14 that compile with start-up code gain 54 to 106 bytes; the 6 without start-up code are identical |
| Acorn, deferred, raw | 23/23 exact ASTs, 2/2 public API matches; 3,419,238 → 3,420,655 bytes (+1,417) |
| Acorn, `-O4` | 3,207,705 → 3,208,088 bytes (+383) |
| warm Acorn parse, user CPU, one module per process, medians of 60 parses, 4 runs each | raw 37.07 to 37.94 → 37.10 to 37.66 ms; `-O4` 34.99 to 35.96 → 35.10 to 35.44 ms: no change |
| replay by hand (section 8) | same report: `boundaryFunctions [3, 4, 5]`, 3 owned functions, 3 receipts |

With base, head and a second base instance in one process the head reads 1 to 8 % slower than both base instances. The
two base instances have the same bytes, which V8 may compile and tune up as one module, so that arrangement favours
the base; the runs with one module per process show no difference.

test262 was not run on the merged head: the checkout has no test262 submodule. The merge queue runs the current edition.
