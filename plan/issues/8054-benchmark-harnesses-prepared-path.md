---
id: 8054
title: "Switch the CI benchmark harnesses to the Prepared IR path, series continued"
status: in-progress
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: refactor
area: ci, benchmarks
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: [8049, 8050, 8051, 8052]
---

# The harness switch

Project-lead decision (2026-12-16, parent #8046): every CI benchmark workflow measures only the Prepared
whole-program path (`wholeProgram: { kind: "prepared-program-required", version: 1 }`). Series keep their names,
JS-host series end, DOM series pause until #8053 with an explicit row.

This issue lands in two PRs. **Slice 1** (this PR): the shared compile helper, `benchmarks/run.ts`, and both
playground sidebar charts. **Slice 2**: size + loadtime (and the browser-runtime rows they feed), Wasmtime hot
runtime, npm-compat perf lanes. Slice 2's blockers are measured below.

Regression tests: `tests/issue-8054-prepared-benchmark-compile.test.ts`, plus the updated
`tests/issue-3904.test.ts`, `tests/issue-3898.test.ts`, `tests/benchmark-lifecycle.test.ts`. Slice 3 (npm-compat perf
lanes): `tests/issue-8054-npm-compat-prepared-lanes.test.ts`, plus the updated `tests/npm-compat-performance-specs.test.ts`,
`tests/issue-5385-npm-native-first-lane.test.ts`, `tests/issue-6851-npm-compat-native-lane-bounded-child.test.ts`,
`tests/issue-3781-npm-perf-lanes.test.ts`, `tests/issue-4666-npm-perf-pairing.test.ts`,
`tests/issue-4585-npm-compat-refresh-resilience.test.ts`, `tests/npm-compat-partials.test.ts`.

## Implementation Plan

Measured on main `5980b8bad8` (2026-12-16, local, 4-core box), using `.tmp` probes and the generators themselves.

**One compile helper: `src/benchmarks/prepared-compile.ts`.** It lives in `src/` because its two kinds of caller
load the compiler differently: `benchmarks/run.ts` and `generate-npm-compat-report.mjs` import `src/` through tsx;
the playground, size and Wasmtime generators import `scripts/compiler-bundle.mjs`, which re-exports it (same
precedent as `src/test262/`). It owns everything a harness must not repeat:

- `compilePreparedBenchmark(program, { target, optimizeLevel?, optimizePasses? })` calls `compileMulti` from
  `src/test262/test262-prepared-entry.ts` with `allowJs`, the target and the Prepared request. Nothing else:
  the path refuses `optimize` and `runtimeEvalProvider: false` (measured: both are refusals on standalone, linear
  and wasi), so wasm-opt runs here via `optimizeBinaryAsync`, optionally to a fixpoint (this folds the three
  copies of `optimizeBenchmarkWasm` the sidebar/size generators carried).
- It returns either a binary (`ok: true`, compile/optimize times, whether wasm-opt applied, the abort-site table)
  or a refusal (`ok: false`, `stage: "refused" | "abort-body" | "host-import"`, the path's own message). An abort
  body means the path could not lower that function, so it counts as a refusal. Both carry
  `compilerPath: "prepared-ir"`.
- The import check runs on the final binary: zero imports on `standalone`/`linear`, only WASI on `wasi`.
- `stripTypes` (ts.transpileModule, ES2022/ESNext) and `typedEntryProgram(js, exports)` build the program shape
  of #8046: the workload stays JS in `bench.mjs` behind a typed TS entry whose exports take numbers and return
  `Number(body(...))`, because JSDoc types nothing on the native lane (#7667).

**`benchmarks/harness.ts`**: `gc-native` → Prepared standalone, `linear-memory` → Prepared linear, O4. `host-call`
is removed from `Strategy`, the report and the default lanes (its history stays in `history.json`). Every Wasm
row carries `compilerPath`. A refusal is a `status: "failed"` row in phase `setup` with `<stage>: <message>`; a
trap at a run-time abort site appends the site (`abortSiteOf`, `scripts/lib/wasm-exn-render.mjs`, reused). The
DOM defs get `pausedUntil: "#8053"`, which records a row with `pausedUntil` instead of compiling. `deps` (the
host-import injection channel) is gone with the host lane.

**Validator** (`scripts/benchmark-lifecycle.mjs`): a Wasm row in `latest.json` and every playground sidebar row
must say `compilerPath: "prepared-ir"`; a paused row must name its issue (`#NNNN`) and may not be the JS row.

**Playground sidebars** (warm and no-JIT): the kernels are compiled, not the DOM `main` and its helpers import
(`scripts/lib/playground-benchmark-wasm.mjs`, shared by both). This was the existing `--kernels-only` mode; it
becomes the only mode and the flag goes. The measurement child instantiates host-free
(`scripts/lib/host-free-wasm.mjs`, no compiler bundle in the no-JIT child) and runs `__module_init`. A refusal
still fails the generator loudly: the artifact publishes all four charts or none (all four compile today).

**Workflows**: no YAML change in slice 1. `benchmark-refresh.yml` runs `pnpm run refresh:benchmarks`, which calls
the switched scripts.

**Failure handling, after the review below.** `compilePreparedBenchmark` never rejects: a throw from
`compileMulti`, wasm-opt or the import check comes back as `stage: "threw"` with the first line of the message, so
the harness records a failed row (#3904) and the run continues; the compile cache holds those results, and the
Binaryen sticky exit code is restored inside the helper. Because the typed entry returns `Number(body())`, the
harness runs the def's workload once as JS after a successful compile and fails the row when it returns anything but
a number or nothing; the sidebar generators require a number from the JS kernel and Wasm = JS before measuring.

**Labelling the series switch.** `history.json` points record `compilerPaths` (strategy → `"prepared-ir"`), series
keep their names; the performance page starts a new segment with a dashed marker at the switch and computes its
trend delta on the latest path only. `validateInternalHistory` checks the shape, and that every Wasm series after
the first labelled point stays labelled. `latest.md` publishes the Prepared compile and wasm-opt as two columns.
Rows still produced by the ordinary pipeline until slice 2 (size, loadtime, browser runtime, Wasmtime runtime)
carry `compilerPath: "ordinary"`; browser-runtime rows no longer replace Prepared sidebar rows.

Code-quality acceptance: one helper, no harness passes compile options of its own; no duplicated optimize loop
in the switched generators; no dead host-call path, `deps` field or `--kernels-only` flag left behind.

## Result (slice 1)

Local runs, Node 24.22.3 (CI pins 25.7.0), main `5980b8bad8` + this branch, 2026-12-16.

`benchmarks/run.ts` (full suite, 4 min 15 s; artifacts restored afterwards, not committed):

| Lane | Measured | Failed (refusal recorded) | Paused |
|---|---|---|---|
| js | 28 | 0 | 0 |
| gc-native (Prepared standalone) | 15 | 9 | 4 (DOM, #8053) |
| linear-memory (Prepared linear) | 0 | 24 | 0 |

gc-native failures: 4 `abort-body` on `js.closure.call` in a program with no function value (#8056, PR #8140 in
review), 5 traps (`unreachable`; `array/slice` names its abort site, "call of a different builtin through a method
value"). Linear refusals: empty array escapes before its element type is closed (9), string array literal not in
#1804 scope (8), `.repeat`/`.substring` not in slice 4 (4), `number[]` vec not registered (3), unresolved parameter
contract (1), mutable string binding without slot (1). #8052 removed the crash; the refusals are the next layer.

Playground sidebars (all four kernels compile, 0 imports, wasm-opt O4 applied, Wasm = JS value):

| Kernel | warm Wasm / JS (us) | no-JIT Wasm / JS (us) | published legacy warm (2026-11-13) |
|---|---|---|---|
| fib | 43,998 / 8,931 | 51,058 / 74,819 | 5,030 / 9,336 |
| loop | 372 / 468 | 379 / 15,794 | 312 / 312 |
| string | 9.0 / 6.9 | 11.0 / 29.2 | 0.2 / 3.5 |
| array | 4,705 / 71 | 2,780 / 607 | 17.7 / 30.5 |

The Prepared numbers are much slower than the legacy series on fib and array: the switch will show as a step in
the published charts.

Dry run of `benchmark-refresh.yml`'s packaging: `packageSnapshot` + `validateSnapshot` accept the committed
artifact set with the new `latest.json` and both new sidebar files.

### Re-run after the review (2026-12-16, Node 24.22.3, this branch merged with main `b19e4b43b9`)

Scoped `benchmarks/run.ts` runs (artifacts restored afterwards): `--suite mixed` (5 defs), `--filter indexOf`
(string/indexOf, array/indexOf), `--suite dom --filter create` (paused row). All exit 0; `latest.json` and the
regenerated `history.json` pass `validateInternalSuite` / `validateInternalHistory`; the new history point carries
`compilerPaths: { "gc-native": "prepared-ir" }` (no linear row measured). The performance page, rendered in jsdom on
that history, draws one switch marker per card and no delta until a second Prepared point exists.

| Benchmark | js | gc-native (compile / wasm-opt) | linear-memory |
|---|---|---|---|
| mixed/csv-parse | 0.642 ms | 6.358 ms (2140 / 3704 ms) | refused: string array literal |
| mixed/text-search | 0.524 ms | abort-body: `js.closure.call` without function value | refused: string array literal |
| mixed/fibonacci | 0.210 ms | 1.291 ms (388 / 1979 ms) | refused: unresolved parameter contract |
| mixed/matrix-multiply | 0.260 ms | 19.30 ms (781 / 2734 ms) | refused: `number[]` vec |
| mixed/sieve | 1.715 ms | 164.4 ms (635 / 2435 ms) | refused: `number[]` vec |
| string/indexOf | 0.036 ms | 0.057 ms | refused: `.repeat` |
| array/indexOf | 5.200 ms | 639.5 ms | refused: `number[]` vec |
| dom/create-elements | 0.107 ms | paused until #8053 | skipped |

Sidebar generators (compiler bundle rebuilt; warm with `--output .tmp/…`, no-JIT artifacts restored): all four
kernels compile, pass the number and Wasm = JS checks, rows say `compilerPath: "prepared-ir"`.

| Kernel | warm Wasm / JS (us) | no-JIT Wasm / JS (us) |
|---|---|---|
| fib | 39,940 / 8,603 | 42,159 / 84,976 |
| loop | 393 / 336 | 362 / 14,452 |
| string | 5.1 / 3.7 | 6.9 / 19.1 |
| array | 2,840 / 45.1 | 3,531 / 513 |

## Review findings (fresh-context review of PR #8166, verdict FAIL) and resolution

| # | Finding | Resolution |
|---|---|---|
| 1 | A compile that throws kills the run; rejected promise cached; exit code not restored | `compilePreparedBenchmark` never rejects (`stage: "threw"`); harness compiles inside its setup try; cache holds results; exit code restored in the helper's wasm-opt step. Test injects a throwing `compileMulti` and checks both Wasm rows fail with `threw: …` and `process.exitCode` is unchanged |
| 2 | `history.json` has an unlabelled step at the path switch | Points record `compilerPaths`; validator `validateInternalHistory`; the performance page (only reader of the file) breaks the line, marks the switch, deltas on the latest path |
| 3 | "Compile times" changed meaning | `optimizeMs` recorded; table has compile and wasm-opt columns per lane |
| 4 | `--strategy host-call` compiles with no target | `ALL_STRATEGIES`/`isStrategy` in the harness; `run.ts` exits 2 on an unknown strategy (tested) |
| 5 | Validator accepts any strategy | `latest.json` allow-list js / gc-native / linear-memory; history allows `host-call` only before the first labelled point. Playground rows have no strategy field (one Wasm/JS pair per row); their `compilerPath` and `mode` are checked |
| 6 | Duplicated `prepareArtifacts`; no-JIT lacks the value check; `Number(...)` hides a non-number | `preparePlaygroundArtifacts` in `scripts/lib/playground-benchmark-wasm.mjs` serves both generators with the number and Wasm = JS checks; the harness checks the workload's own JS result type before timing (test with a string-returning `run`) |
| 7 | Ordinary-pipeline rows published unlabelled | Size, loadtime, browser-runtime and Wasmtime runtime rows carry `compilerPath: "ordinary"`, validator rejects any other value on them; browser-runtime rows stop overwriting Prepared sidebar rows; remaining host lanes listed below |

## Remaining (slice 2), measured

- **Size + loadtime** (`generate-size-benchmarks.ts`), and through its loadtime assets the local-only
  browser-runtime rows: fib/loop/string/array kernels compile on Prepared standalone; `dom`, `style`, `calendar`
  and the how-it-works DOM snippet need #8053 and need a paused representation in `size-benchmarks.json`.
  `website/public/benchmarks/runtime-benchmark.js` builds JS-host imports and never calls `__module_init`, so it
  must learn the host-free shape first.
- **Wasmtime hot runtime**: 0/5 programs compile. Cold: `top-level global storage needs a number or, on the
  carrier-export projection, a non-Boolean slot` (all five). Warm driver: `identifier "performance" is not in
  scope` (no clock on Prepared `wasi`). Further: `string-hash` mutable string binding without slot, `object-ops`
  property read off its source carrier. Switching now would publish five failed rows, and the generator and the
  landing page have no failed-row shape yet.
- **npm-compat perf lanes**: every driver keeps top-level state, which the Prepared path refuses. Acorn probe
  (`compileMulti`, Prepared standalone, no wasm-opt):
  - top-level `var`/`const` driver state: refused, `module binding chunks has no exact typed storage`;
  - state inside the exported function, `export function`, a `+=` string loop, but `checksum += parse(...).body.length`
    without `Number(...)`: one abort body, `compound assign RHS has no numeric carrier (got dynamic)`;
  - the same with `checksum += Number(parse(...).body.length)`: 0 abort bodies, 0 imports, checksum 422 = Node,
    compile 300 s (box loaded), 4.5 MB, median 195 ms per parse (5 runs).

  So two of the four #8046 driver workarounds are still needed (no top-level driver state; `Number(...)` around
  the accumulated value); `export function` and the `+=` string loop are not. The lane code
  (`compileStandaloneLane`, `compileNpmCompatPerfLane`, the static-evaluation stage, the opt budget) is its own
  change.
- **Host-call lanes outside `benchmarks/run.ts`** (not part of `refresh:benchmarks`, nothing publishes them):
  `benchmarks/strings.bench.ts` (3 `host-call` benches), `benchmarks/arrays.bench.ts` (4), `benchmarks/pako-bench.ts`
  (adler32 `host-call` strategy), and the `buildImports` JS-host instantiation in `bench-harness.ts`, `perf-suite.ts`,
  `react-reconciler-bench.ts`, `react-scheduler-bench.ts`, `threejs-math-bench.ts`. Each moves to
  `compilePreparedBenchmark` or is retired.
- **Wasmtime module-size rows** (`wasm-host-wasmtime-module-size-per-test.json`) mix js2wasm AOT with Javy and
  StarlingMonkey sizes and are not tagged yet; they switch with the Wasmtime lane.

## Second review (fresh context, verdict PASS WITH NITS) and resolution

| # | Finding | Resolution |
|---|---|---|
| 1 | Performance page: the gc-native gradient fill is one path across the switch | `pathSegments` splits a series by compile path; the line and the fill are built per segment (jsdom check: two fills, no bridge) |
| 2 | Landing chart drops paused rows | `perf-benchmark-chart.js` renders a row with `pausedUntil` as a labelled `paused (#8053)` bar |
| 3 | Validator holes | paused rows: `medianMs === 0`, other timings 0 or absent, no `status`/`error`/`failedPhase`/`binarySize`/`compileMs`/`optimizeMs`; `compilerPath` rejected on JS rows; history medians must be > 0; timestamps must be `toISOString` form; `compilerPaths` may only name strategies the point measures (tests in `tests/benchmark-lifecycle.test.ts`) |
| 4 | The JS source check reruns the workload per Wasm lane | cached by source next to the compile cache; message prefixed `JS source check:`; a throw in the check is a failed row too (test counts one run for two `runBenchmark` calls) |
| 5 | Speculative helper surface; stale warning | `unoptimizedBytes` removed (no caller; the test compares with an unoptimized build). `target: "wasi"` and `TypedEntryExport.arity` stay: slice 2 uses them (Wasmtime on Prepared `wasi`; npm-compat drivers take `(iterations)` / `(iterations, runtimeSeed)`). `optimize()` clears the warning when a pass after the first declines (tested with an injected decline) |
| 6 | Several switch markers at one index | one marker per point index per card |

## Slice 3 plan: npm-compat perf lanes (`scripts/generate-npm-compat-report.mjs`)

Measured on this branch (base #8166 `48353de6e7`, 2026-12-16, local probes in `.tmp`):

- Acorn, Prepared standalone, driver importing `./acorn.mjs`, state inside the exported function, `Number(...)` around
  the accumulated value: compiles in 226 s, 4.79 MB raw, 0 imports, checksum 422 = Node.
- The generic driver's binding prelude (`const __pkgNs = { parse }` and the `__pkg.x(...)` calls) is refused inside a
  function: an object built from named imports, a namespace import and a default import binding are all
  "identifier … is not in scope"; only a direct call of a named import compiles. Measured on a two-line clsx-shaped
  package: the direct-call driver compiles and matches Node in both lanes.
- Packages refuse first on their own code: uuid (`module binding byteToHex has no exact typed storage`), redux
  (rest/default param), hono/axios/three/tailwindcss/jest/stylelint (an async function declaration), lodash-es,
  moment, marked, lit, styled-components, cookie (each its own refusal).

Structure:

- **One lane pipeline.** `measurePreparedLane(lane)` replaces `compileStandaloneLane`, `compileNpmCompatPerfLane`,
  `runStatic` and `runDynamic` (four copies of compile → instantiate → checksum → measure). A lane is data: input mode,
  sample op, Prepared program, optional static-operation export, optional runtime seed, the Node operation.
  `buildPreparedLaneBinary` compiles through `compilePreparedBenchmark` (no wasm-opt there) and then runs the existing
  #6742 budget ladder `optimizeStandaloneLaneBinary` on the raw binary; Acorn's static fold (`foldStaticOperation`)
  compiles the stage and the residual through the same helper.
- **Programs.** Bespoke lanes (Acorn, clsx, cookie): `typedEntryProgram(driver)` plus the package file
  (`packageDriverProgram`). Generic lanes: `resolvedDriverProgram` resolves the driver's file graph with
  `ModuleResolver`/`resolveAllImports` (standalone options, as `compileProject` does) and hands every file plus the typed
  entry to the Prepared entry.
- **Drivers** (`tests/dogfood/npm-compat-perf-specs.mjs`): one export `__npmCompatStandaloneBenchmark` per lane
  (`(iterations)` / `(iterations, seed)`), state inside it, `Number(...)` around each operation, operations call the
  imported bindings directly (`bindingPrelude` removed). The unused `__npmCompatStaticOperation` of the generic driver
  goes.
- **Records.** Every lane record carries `compilerPath: "prepared-ir"`; a refusal is a failed lane
  (`compile-error`/`host-import-error`, diagnostic `<stage>: <message>`), never an ordinary-pipeline compile; a run-time
  abort names its site. `performanceMethodology` and each history point carry `compilerPath`; chart rows too.
- **JS-host lane ends.** `--lane js-host`, its four bespoke probes, `runHost`, the host import object, the
  host-only diagnostics (`--diagnostics-only`, `--inspect-boundaries`, `--inspect-result-floor`,
  `--inspect-constant-floor`) and the ordinary-pipeline inspection flags (`--inspect-wat`, `--inspect-ir`,
  `--inspect-imports`, `--linked-standalone`) go; `measureJsHostPerf`, `resolveNativeFirstPerfLane` and the JS-host child
  lane go from `scripts/lib/npm-compat-perf.mjs`. `npmPerfRows` drops the `jsHost` row; the history backfill still reads
  `jsHost` of earlier reports. Lit's JS-host-only probe is replaced by the generic lane. The per-package
  `compileOptions` (one entry, `allowFs`) no longer reach a compile: the Prepared helper takes no options.
- **Workflow.** `npm-compat-refresh.yml` passes no `--lane`; `both` now means the two standalone lanes. No YAML change.

Acceptance: CI runs no JS-host perf lane and no ordinary-pipeline compile in this generator; each lane record says
`compilerPath: "prepared-ir"`; Acorn's dynamic lane and both clsx lanes measure with checksum = Node; a refusing package
is a failed row with the refusal. Code quality: one lane pipeline, no duplicated compile/measure arms, no dead JS-host
branches or flags left.


## Result (slice 3)

Local `--perf-only --no-write` runs of the generator on this branch (`abe86dc47a`, base #8166), Node 22.23.5, 4-core box
shared with another agent, 2026-12-16. Times are wall clock; "compile" is Prepared compile plus wasm-opt (plus the
static stage for Acorn's static lane). No artifact written.

| Package | Lane | Status | Compile (Prepared / total) | Binary (raw → O4) | Checksum Wasm / Node | Wasm / Node per op | Wasm speed vs V8 |
|---|---|---|---|---|---|---|---|
| acorn | standalone-dynamic | measured | 219 s / 340 s | 4.79 MB → 4.85 MB | 422 / 422 | 80.9 ms / 10.5 ms | 12.5 % |
| acorn | standalone (static fold) | measured | stage 4.79 MB, run once 2.4 s; residual 0.1 s / 227 s | 117 B → 74 B | 422 / 422 | residual `iterations * 422` | n/a (folded) |
| clsx | standalone | measured | 2.7 s / 6.7 s | 70.7 KB → 59.1 KB | 7 / 7 | 0.17 µs / 0.03 µs | 14.5 % |
| clsx | standalone-dynamic | measured | 1.5 s / 4.7 s | 71.3 KB → 60.1 KB | 14 / 14 | 0.37 µs / 0.07 µs | 18.7 % |
| uuid (generic graph) | both | failed (compile-error) | 0.6 s | — | — | — | `refused: module binding byteToHex has no exact typed storage: unsupported` |
| cookie | both | failed (compile-error) | 0.7 s | — | — | — | `refused: ir/from-ast: property assignment on closure()->dynamic is not in slice 4 (<module-init>__closure_3)` |

Every lane record carries `compilerPath: "prepared-ir"`, all measured binaries have 0 imports, the history point carries
`compilerPath` and `optimizationLevels: { standalone: 4 }`. Acorn's O4 took 115 s.

Tests: the files listed at the top pass (pre-push hook, each alone). `issue-4585` "reuses the ambient parseInt slot"
failed on main `8705b0ba37` too: parseInt is native since #6708 (no `env.parseInt` import), and the test called the raw
export with a JS string, which reads `NaN`; it now checks for no ambient import and calls through `wrapCompiledExports`.
`dogfood/npm-compat-upstream-sources` "refuse missing adapter results" (a workflow text pin) fails on main and here alike.
No reviewer agent could be spawned from this session: the adversarial review is still owed before the hold is released.

## Review of slice 3 (fresh context, verdict FAIL) and resolution

| # | Finding | Resolution |
|---|---|---|
| 1 (high) | `resolvedDriverProgram` flattened the file graph but dropped the importer → specifier → target edges `compileProject` keeps (#3654), so a bare specifier such as `import { twice } from "dep"` failed (`direct call to "twice" has no exact AST-site plan`) | `keyedProjectGraph` (`src/resolve.ts`) now keys a resolved graph and its edges for both `compileProject` and the generator (the duplicate loop in `compileProject` is gone). `PreparedBenchmarkProgram.projectResolutions` reaches the Prepared entry through a new `Test262CompileOptions.projectResolutions`, which `present` hands to `analyzeMultiSource`. The driver programs moved to `scripts/lib/npm-compat-driver-program.mjs`; test "a package graph resolved on disk keeps its bare-specifier edges" (two packages, `pkg` imports `dep` by name) compiles and returns 9, and refuses without the edges |
| 2 | `hostBlocked`, from the ordinary package-entry compile, still chose in-process vs child | `resolveStandalonePerfLanes({ bounded })`; a refresh always measures a generic lane in the bounded child (`bounded: !perfOnly`, budget `PERF_LANE_BUDGET_MS` = 120 s); the `report` parameter is gone from `perfNpmCompatPackage`. #6660 test updated. (Corrected by the second review: on main only a host-blocked package ran in the child, with its package-entry harness budget (120 s default, 180 s workloads, 600 s typescript); an unblocked one ran in process, unbudgeted. The budget rule and its measurement are below.) |
| 3 | `npm-compat-chart.js` ignored the history points' `compilerPath` | A series breaks where the compile path changes (line and fill per segment) and a dashed marker titled "Compile path switched to prepared-ir" marks the switch. `pathSegments` mirrors `performance.html`'s, which lives in a classic inline script and cannot be imported. Test `tests/issue-8054-npm-compat-chart-path-switch.test.ts` |
| 4 | Driver-shape refusals ("identifier `__pkg` … is not in scope") blamed the package | `labelDriverShapeRefusal` prefixes `driver: ` when the refusal names the spec's default or namespace binding; issue #8093 filed for the IR gap |
| 5 | A setup failure was labelled `compilerPath: "prepared-ir"` | `failedLane` omits `compilerPath` for a failure in a harness phase before any compile (`phase: "setup"` or `"resolve"`) |
| 6 | Open issues cited removed generator flags | Dated note in #3780, #4121, #6879, #7016, #6849 |
| 7 | The #4585 parseInt test change is off-topic | Kept: the same file's other test pins this PR's generator, so the pre-push hook runs the whole file, and main's parseInt test fails on main `aecce7f1c2` (`expected [] to have a length of 1`). #6742's test now also pins the deleted #3781 receipt edge: the Flatten omission counts at O4 only, and no other O4 warning does |

Re-measured with and without the edges (static lane, Node 24, 2026-12-16, this branch with main `aecce7f1c2`):
marked, react, react-dom, hono, lodash, lodash-es, axios, uuid, redux, styled-components, moment and three refuse
identically either way, on their own code; react-dom (1 bare edge), axios (54) and styled-components (4) have bare
edges but refuse before them. Only lit changed: without the edges, `class I evaluates its extends clause at its
definition`; with them, `export CSSResult has no local binding the Prepared path plans` (the re-export gap
styled-components hits too). So no first refusal measured today was caused by the harness except lit's. Generator
`--perf-only` runs: uuid (`byteToHex` storage), marked (#7842), react-dom (`module` storage), cookie
(closure property assignment) fail as before.

## Second review of slice 3 (fresh context, verdict PASS WITH NITS) and resolution

| # | Finding | Resolution |
|---|---|---|
| 1 | The 120 s child budget was not "what every run used" (see the correction above); every generic lane of a refresh now pays a child: tsx cold start, resolve, Prepared compile, wasm-opt (75 % of the budget) and measurement | Measured (2026-12-16, this branch with main `22c24b2586`, Node 22.23.5, 4-core box, otherwise idle). Lane child alone (`--perf-only --lane standalone-static --lane-budget-ms 120000`, the command the parent spawns): uuid 16.4 s, lodash-es 15.0 s, three 15.6 s (two or three run at once), jsdom 33.2 s, typescript 32.0 s; Prepared refusal after 0.8-14.4 s in each. A whole refresh of uuid's static lane (`--only uuid --no-write --lane standalone-static`, the package entry plus the child) took 43 s. Rule: the budget stays 120 s, sized for the child's fixed cost (≤ 33 s measured) plus a Prepared compile of a small graph; no generic package compiles on the Prepared path today, so no measurement asks for more. When one compiles and overruns, its row names the overrun phase (`laneBudgetOverrun`), and the budget is raised for that package from its measured child time, as #6742's ladder already trades `-O` level for time inside it |
| 2 | Acorn runs in process, unbudgeted, as on main | Kept: its Prepared compile plus O4 measured 219-340 s, so a bound would need ~600 s and a runner slower than this box could lose the only measured large row. Listed under Remaining |
| 3 | `projectResolutions` reached `buildProjectModuleResolutionLookup` unchecked | `checkProjectResolutions` (`src/test262/test262-prepared-entry.ts`) runs beside `sourceGraph`: every importer and target must be a string naming a supplied source, else `invalidRequest`. Test "rejects import edges whose importer or target is not a supplied source" |
| 4 | The website's JS-host view looked current | The toggle reads "JS host (ended)" with a title when the current report has no JS-host lane. Test in `tests/issue-8054-npm-compat-chart-path-switch.test.ts` |
| 5 | #6702 and #6876 cite removed flags | Dated notes added (`--inspect-wat`, `--lane js-host`) |
| 6 | Concurrent local runs share the driver file name | The driver file name carries `process.pid` |

## Remaining after slice 3

- Most packages refuse on the Prepared path before the driver matters (list in the slice 3 plan); each is a failed row
  with its refusal until the IR covers it.
- Generic specs that need a namespace or default import (lodash, webpack, moment, jest, stylelint, tailwindcss) will
  refuse on "identifier … is not in scope" even once their package compiles: an import binding other than a named one
  is not visible inside a Prepared function body (#8093). The row says `driver: …`.
- react's driver refuses `identifier "version" is not in scope`: a named import of a CommonJS package read as a value,
  not a call. Not labelled as the driver's; not investigated.
- The website's npm-compat card still has a JS-host speed column; it shows no value now, and the toggle says "(ended)".
- Acorn's lanes (and the cheap clsx and cookie lanes) run in the generator's process with no wall-clock budget, as on
  main: Acorn's Prepared compile plus O4 takes 219-340 s here. A hang there stalls the refresh until the job timeout.
- Rows carried forward from earlier reports (stale packages) keep their ordinary-pipeline standalone rows without
  `compilerPath` until the package is measured again.
- Slice 2 items (Wasmtime lanes, host-call benches outside `run.ts`, Wasmtime module-size rows) are unchanged.
