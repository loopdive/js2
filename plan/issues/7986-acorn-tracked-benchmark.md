---
id: 7986
title: "Tracked benchmark: paired Acorn timing, call census and a micro-tokenizer, in CI"
status: ready
sprint: current
created: 2026-12-15
updated: 2026-12-15
priority: high
horizon: l
feasibility: medium
reasoning_effort: max
task_type: performance
area: compiler
goal: performance
parent: 7682
related: [7981, 7983, 7984, 7985, 7987, 7988, 7991, 7992, 7993, 7551, 7563, 7616, 5336, 3915, 3673]
assignee: "ttraenkler/claude-perf"
---

# #7986 — Tracked benchmark: paired Acorn timing, call census and a micro-tokenizer, in CI

Child of [#7682](./7682-acorn-at-v8-optimizing-tier-speed-on-the-ir-path.md) and parent of six slices. #7682's goal is a
ratio: how much slower compiled Acorn parses its own source than Acorn in V8, both measured by hand today. One command
builds Acorn on the Prepared path (the whole-program IR front door, `prepared-program-required`), checks its 23 ASTs and
2 public APIs, counts the function entries of one warm parse (the _call census_: 18,713,225 on main `9f759c8dd0`) and
times it against V8. A job after each measured merge records the result, the site shows the trend, and a merge-queue
lane can refuse a change that makes a parse enter more functions (open question 1). No file under `src/` changes. The
census tool, slice 1, goes first: the entry-count criteria of the sibling issues run it.

## Problem

The lead answered "how many function entries does one warm self-parse cost on main?" seven times on 2026-12-15, by hand,
with the scratch census (1,699 lines in 18 scripts, two minutes a run; `perf-main-<commit>/.tmp/census/census.json`):

| Main                   | `28614f83` | `c15b745da0` | `9eaea0239f` | `c44cbb9c41` | `8e6d1c1065` | `7ee47bbbb1` | `9f759c8dd0` |
| ---------------------- | ---------: | -----------: | -----------: | -----------: | -----------: | -----------: | -----------: |
| Entries per warm parse | 25,178,519 |   22,685,107 |   22,111,720 |   21,797,346 |   21,492,118 |   18,809,401 |   18,713,225 |

Nobody else can produce the next column, and nothing notices one that goes up. Why:

| What exists (main `9f759c8dd0`)                                                                                                                                    | What is missing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `tests/dogfood/acorn-prepared-standalone-corpus.mjs` (Session B) builds Acorn 8.16.0 on the Prepared path and compares 23 ASTs and 2 public APIs with native Acorn | Nothing runs it: no `package.json` script, no workflow; the one vitest case is opt-in (`tests/dogfood/acorn-prepared.test.ts:175`). A merge can break the build unseen                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `tests/dogfood/acorn-prepared-paired.mjs` (Session B) runs one _paired group_: the lanes take turns inside each block, so machine noise hits all of them           | Six groups, medians, the change against a control and the ratio to V8 are worked out by hand, in two metrics: the parent's baseline mixes thread-CPU and wall rows (`7682:55-61`). On the lead's `28614f83` groups the ratio is 10.27 by wall and 13.12 by thread CPU. Session B's comments of 2026-12-15 20:31-21:08 UTC (PR #7526 comments 7748881681, 7749728612 and 7749880540; "B's 21:08 comments" below) give 32.484 ms against V8's 3.926 ms, 8.27×, metric not named; at `9dc213c3bab7` (after #8088) B gives 32.038 ms against 3.885 ms, 8.25× (comment 7750601976), and the lead's census counts 18,331,373 entries |
| The lead's census (`.tmp/acorn-plan/census-helpers/`)                                                                                                              | Not in the repository. It rewrites `wasm-opt --print` text (Binaryen 132's layout), finds Acorn's functions through a hand list, and its helper families miss 13 helpers, the 11 entered ones with 1,417,558 entries at `9f759c8dd0`                                                                                                                                                                                                                                                                                                                                                                                           |
| The parent's acceptance: a warm parse at or below V8 "on the CI runner" (`7682:34-37`)                                                                             | No job produces that figure (`7682:39-42`). `npm-compat-refresh.yml` times the ordinary pipeline: 105,958 µs against 7,262 µs (`benchmarks/results/npm-compat-perf.json` at `9f759c8dd0`, refreshed 2026-12-15 19:35 UTC)                                                                                                                                                                                                                                                                                                                                                                                                      |

## Measurement

Probes in `.tmp/acorn-plan/plans/scratch/7986-revise/` (round 2: `r2/`) and `scratch/7986-polish/` (`polish/`, load
about 1), on the lead's 4-core box, 2026-12-15, Node v22.23.5 unless stated; slices check committed inputs.

**Census by rewriting the binary** (one counter per function, bumped after each body's locals), main `9f759c8dd0`:

| Module                                   | Functions | Entered | Entries per warm parse | Check                                                                                                      |  Time |
| ---------------------------------------- | --------: | ------: | ---------------------: | ---------------------------------------------------------------------------------------------------------- | ----: |
| raw, 3,025,441 B, sha256 `01daa89294cd…` |     1,430 |     598 |             18,713,225 | equal to the lead's census in all 1,430 functions; 503,272 into `__unbox_number`, as in B's 21:08 comments | 2.4 s |
| O4, 2,994,301 B, sha256 `26c7a8feb619…`  |       878 |     451 |             10,824,362 | five repeats equal                                                                                         | 2.5 s |

Time: the whole process, three warm-ups and five counted parses (`r2/census-time-*.log`, load 4.3 to 4.7). The first
parse enters 18,720,176 functions and module init 346,406 (raw). Acorn's own 398 functions take 936,064.

**Micro-tokenizer** (the lead's lexer over a fixed 97,000-character text; `9f759c8dd0`; every module returns 7049499269;
compile time in a fresh process, `r2/layout-probe.mjs` and `r2/ordinary-probe.mjs`, load 2.7 to 8.6):

| Module                              | Compile |   Bytes | Functions | Entries per run | O4 (`polish/micro-o4-warnings.log`) |
| ----------------------------------- | ------: | ------: | --------: | --------------: | ----------------------------------: |
| untyped JavaScript, Prepared        |  10.0 s | 386,570 |       166 |      14,575,460 |                               6.3 s |
| typed TypeScript, Prepared          |   3.7 s | 296,704 |       157 |       3,478,654 |                               3.1 s |
| typed TypeScript, ordinary pipeline |   2.4 s | 272,240 |       108 |         208,635 |                               1.3 s |

Layouts: slice 3 gives them verbatim. The typed modules are one file as `lexer-scalar.ts` exports nothing: a file
importing `lex` compiles (TS2306 unreported under the corpus options) but `run` becomes an abort body and traps; with
`export { lex }`, the two-file build enters the same 3,478,654 functions in another module (304,301 B, 153 functions).

`benchmarks/tokenizer/fast-tokenizer.ts` (#3673) does not compile on the Prepared path: `type-resolution-unsupported` at
`isIdStart`; with `i32` replaced by `number`, at `tokenize` (its `Int32Array` parameters). At `28614f83` the untyped
module entered 15,146,086 functions per run (`plan/notes/7682-acorn/7986.notes.md:97`).

**Aggregation.** The lead's `c44cbb9c41` groups (six, Node 25.9.0, no flags; lanes `main` = O4 of `9eaea0239f`,
`candidate` = O4 of `c44cbb9c41`, `v8`), aggregated as under "What changes": candidate 107.417 ms thread CPU, V8 10.758
ms, change −4.86 % (wall 112.319 ms, 13.672 ms, −0.99 %); the parent's row (`7682:57`) has 107.4, 10.8, 4.9 %.

**Toolchain.** Raw modules are byte-identical across hosts (`c15b745da0`: `23a6bfe01ae5…` on the lead's box and B's,
`7983:52`); their O4 is not (lead, Binaryen 132 only: 2,939,344 B `8926129df22c…`; B: 2,939,242 B `11d3df154aca…`). A
forked child inherits the Node flags (in `process.execArgv`) and `NODE_OPTIONS` (not in it; `r2/fork-inherit.log`: heap
limit 8,240 MB under the flag, 3,120 MB through `NODE_OPTIONS`); the lead's box sets 8 GB there.

**Time per phase.** CI column: B's times scaled by 1.84 (V8's Acorn time on CI, 7,262 µs in `npm-compat-perf.json`, over
B's 3.949 ms, `7983:62`; B's 21:08 comments: 3.926 ms, 1.85), else the lead's figure as a bound.

| Phase                                                               | Measured                                                                                                                                                                                                 |       CI estimate |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------: |
| Prepared compile with the 23 + 2 checks                             | 34-55 s on B's host (`7983:52`, `7981:39`); 70.8 s compile, 88.2 s process, peak RSS 3,617 MB (review's 4-core container, `7ee47bbbb1` plus plan files); 126.7 s on the lead's loaded box (`9f759c8dd0`) |          60-100 s |
| O4                                                                  | 33-38 s on B's host (same lines); 64.5 s on the lead's box                                                                                                                                               |           60-70 s |
| replay of the O4 file (23 + 2 checks)                               | not measured; a cold self-parse took 0.39-0.56 s (committed group receipts)                                                                                                                              |        under 20 s |
| census, raw and O4                                                  | 4.9 s (above)                                                                                                                                                                                            |        under 10 s |
| six paired groups: three lanes (the series job), four with `--base` | 81 s for three (lead's `28614f83` groups, `7986.notes.md:188`), 38-42 s of it per Wasm lane in both committed group sets (`polish/lane-time.log`)                                                        | 60-90 s; 90-130 s |
| micro-tokenizer, three builds and their O4                          | 16.1 s and 10.7 s (above)                                                                                                                                                                                |        under 60 s |
| whole post-merge job                                                | job setup: 36 s per lane (`7563:113`)                                                                                                                                                                    |           4-7 min |

## Implementation Plan

### What changes

1. **Census tool.** For any zero-import standalone module: add one i64 counter per function to a copy, run the measured
   export after warm-ups, report entries per function and per helper family; seconds, no Binaryen text. Entries only: a
   count inside a function, such as the 107,420 `readInt` conversions in 3,043 entries of B's 21:08 comments, needs
   another counter (open question 5). It is not `JS2WASM_EXEC_CENSUS` (#4157), which adds counters for named functions
   at compile time, on the ordinary pipeline only, and stays for `tests/issue-6973-*`.
2. **Benchmark command** over a small registry of programs. Per program: build with one checkout's compiler, check, O4
   with the locked Binaryen, check again, count raw and O4, and for Acorn run Session B's paired runner in six groups
   and aggregate them. Output: one `result.json`, one Markdown table.
3. **Fast programs.** The micro-tokenizer in its three variants: seconds to compile, so a developer measures before
   pushing. Its typed variant replaces `benchmarks/tokenizer/`. #7992's array kernel (`benchmarks/prepared/array-walk/`)
   joins as a row of #7992 slice 2.
4. **Series.** A job after each measured push to main runs the command, uploads the result, and the site plots it. It
   runs on the workflow's pinned Node 25.7.0 (`benchmark-refresh.yml:27`, checked at `:172`), not Session B's 25.9.0
   (`7981:43`): the parent's acceptance is about the CI runner, and every result records its Node and V8.
5. **Gate.** A `quality` lane, in `merge_group` only (lead decision, 2026-12-15), builds every program's raw module with
   the base and head compilers and fails when a raw entry total rises without an allowance; no O4, no timing.

**The tracked figure is warm thread CPU** (lead decision, 2026-12-15). Per lane: the median of each block's two samples,
then of a group's 15 block medians, then of the six group figures; wall time and process CPU, computed alike, are
printed beside it. A lane's _paired change_ is, per block, its block median over the control's (with two controls, over
their mean), minus one; median within each group, then across groups. The _noise floor_ is the second control's change
against the first: about 1.15 times a candidate's spread against two controls (√2 against √1.5); B's duplicate against
the mean of both (`7983:64`) has 1/√3 of a candidate's spread. #7682 is met when one run's thread-CPU and wall ratios to
V8 (quotients of two lane figures) are both at or below 1. Gates use only the census: it is exact.

### Where it lives

All tooling, outside `src/`. New files, one concern each; each slice also adds one test file
(`tests/issue-<slice id>-….test.ts`; slice 5: `scripts/prepared-benchmark-site.test.mjs`):

| File                                                                         | Slice | Concern                                                                                                                                                                                                                                                                                                                                        |
| ---------------------------------------------------------------------------- | ----: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/wasm-census/instrument.mjs`                                         |     1 | `instrumentEntries(bytes) -> { binary, functions }`: the binary rewrite, pure                                                                                                                                                                                                                                                                  |
| `scripts/wasm-census/count.mjs`                                              |     1 | `countEntries(bytes, { init, run, expect })`: three warm-ups, five measured runs that must agree                                                                                                                                                                                                                                               |
| `scripts/wasm-census/families.mjs`                                           |     1 | the family table (data, ported from the committed `categories.mjs`) and `summarize(functions)`                                                                                                                                                                                                                                                 |
| `scripts/wasm-entry-census.mjs`                                              |     1 | command line (`package.json`: `census:entries`, plain `node`)                                                                                                                                                                                                                                                                                  |
| `benchmarks/prepared/programs.mjs`                                           |  2, 3 | registry: variants (pipeline, the source paths the build reads), measured export, expected result, expected O4 warnings, JavaScript reference                                                                                                                                                                                                  |
| `benchmarks/prepared/build.mjs`                                              |     2 | build with one checkout's compiler, verify, O4, verify again                                                                                                                                                                                                                                                                                   |
| `benchmarks/prepared/aggregate.mjs`                                          |     2 | pure: group documents -> lane figures, paired changes, noise floor, ratios                                                                                                                                                                                                                                                                     |
| `benchmarks/prepared/compare.mjs`                                            |  2, 6 | pure: two results (and, in slice 6, allowances) -> a verdict per program, the raw module's and the O4 module's apart                                                                                                                                                                                                                           |
| `benchmarks/prepared/report.mjs`                                             |     2 | result -> Markdown                                                                                                                                                                                                                                                                                                                             |
| `benchmarks/prepared/run.mjs`                                                |     2 | the command (`benchmark:prepared`: `node --max-old-space-size=8192 --import tsx`, the corpus script's form, `:4`): phases, lanes, time limits, `TIMING_ARGV`, host identity                                                                                                                                                                    |
| `benchmarks/prepared/child-usage.mjs`                                        |     2 | `--import` hook, given to build and census children through `NODE_OPTIONS` (never to timed ones), so every Node process they start writes `process.resourceUsage()` at exit, `wasm-opt` included (the locked one is a Node program the O4 process runs as a child, `src/optimize.ts:827`); a phase's peak RSS is the largest of its processes' |
| `benchmarks/prepared/micro-tokenizer/`                                       |     3 | the three sources, moved from the inputs                                                                                                                                                                                                                                                                                                       |
| `scripts/lib/main-line-artifacts.mjs`, `scripts/prepared-benchmark-site.mjs` |     5 | the shared artifact lookup; the publisher                                                                                                                                                                                                                                                                                                      |

| Changed file (at `9f759c8dd0`)                                         | Slice | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------------------------------------------------------- | ----: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `package.json`                                                         |  1, 2 | the two scripts above                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `benchmarks/tokenizer/`, `tests/issue-3673-fast-tokenizer.test.ts`     |     3 | removed: one typed tokenizer stays, the one that compiles on the Prepared path                                                                                                                                                                                                                                                                                                                                                                                |
| `.github/workflows/benchmark-refresh.yml`                              |     4 | job `prepared-benchmark` beside `measure-and-gate` (`:42`): same guard (`:43`), `ubuntu-24.04`, `env.NODE_VERSION`, `timeout-minutes: 30`; `promote-benchmarks` does not need it (`:261-266`)                                                                                                                                                                                                                                                                 |
| `docs/ci-policy.md`                                                    |  4, 6 | §6 (`:1094`): the job, replacing the A/B paragraph `:1096-1100` that `benchmark-refresh.yml:221-225` removed; §7 (`:1162`): the lane                                                                                                                                                                                                                                                                                                                          |
| `scripts/test262-ir-site-measurements.mjs`                             |     5 | `mainLine` (`:34`), `listAll` (`:43`), `producingRun` (`:53`) and `dailyMeasurements` (`:199`) move to the shared helper; the workflow (`:56`) and job (`:27`) names become fields of `KINDS` (`:181`)                                                                                                                                                                                                                                                        |
| `.github/workflows/deploy-pages.yml`                                   |     5 | a new step after `:136-144` runs the publisher (that step's run line is asserted at `scripts/test262-ir-pages-artifacts.test.mjs:1173`)                                                                                                                                                                                                                                                                                                                       |
| `scripts/build-pages.js`, `website/public/benchmarks/performance.html` |     5 | two file names join `:564-572`; one section with `<trend-chart>` (`website/components/trend-chart.js`)                                                                                                                                                                                                                                                                                                                                                        |
| `.github/workflows/ci.yml`                                             |  5, 6 | the site test joins `:901-906`; lane `prepared-census` in the matrix (`:88-94`) with one step `if: steps.npm_compat.outputs.only != 'true' && matrix.lane == 'prepared-census' && github.event_name == 'merge_group'`: like every step after the install, it skips an npm-compat artifact-only change, for which nothing is installed (`:159-163`); on push to main the lane pays only its setup; the history fetch (`:122-123`) includes it in `merge_group` |
| `tests/issue-7551-job-skip-propagation.test.ts`                        |     6 | the lane set (`:465`) gains `prepared-census`; one lane per step (`:469-474`) still holds. The npm-compat guard on the new step needs no new assertion: `tests/issue-4130-npm-compat-promotion-fast-path.test.ts:81-94` requires it on every step but checkout and the classifier                                                                                                                                                                             |

Reused unchanged: the corpus script (compile mode, then `--wasm` on the O4 file with its own `--out-dir`: both modes
write `report.json`, `:345`); the paired runner (one process per group); `optimizeBinaryAsync` (`src/optimize.ts:301`,
`{ level: 4, preserveNames: true }`); `compileMulti` (`src/test262/test262-prepared-entry.ts:738`), `compile`
(`src/index.ts:1248`); `changeSetNumericAllowances` (`scripts/lib/change-scope.mjs:228`); `collectFunctionSizes`
(`scripts/check-func-budget.mjs:172`). Not carried over: the text rewrite, the scratch call and allocation counters, the
Acorn name list (a name that starts with neither `__` nor `native-realm:` is the program's: the same 398).

Requests to Session B, who owns the corpus script and the paired runner (nothing else in them changes):

- **R-B1** (only the timing of the fast programs waits for it): let `measure` (`acorn-prepared-paired.mjs:18-73`) take
  the measured export and the expected result as parameters and accept a JavaScript reference other than the pinned
  Acorn; today `:26`, `:38-39` and `:51-54` fix them. With nothing set, the file behaves as now.
- **R-B2** (slice 3): move the eight compile options (`acorn-prepared-standalone-corpus.mjs:232-241`) into
  `tests/dogfood/prepared-standalone-options.mjs`, imported by the corpus script and by `build.mjs` (two lines in the
  corpus script, which cannot be imported because it runs `main` on load, `:365`). Otherwise a test pins them equal.

### Soundness

| Hazard                                                            | What the design does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Pinned by                                                                                                                                                                              |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The counters change what the module computes                      | One added memory of `ceil(8 × functions / 65,536)` pages (at least 1) at its spec position (after the table section, before tag and global); one export `__census_memory`; a stack-neutral prefix per body. No function, type, global or local index moves                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | WAT fixture with known calls (`leaf` 10, `twice` 5, `never` 0, `run` 1), same result with and without counters; a fixture with a tag section; an 8,193-function fixture gets two pages |
| Sections the rewrite cannot keep                                  | Refused: imports, an existing memory, an existing `__census_memory` export, an active data segment, a custom section that addresses code by offset (`metadata.code.*`), an unknown local type. Kept unchanged: passive data segments and the `datacount` section                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | One refusal test each; a passive-segment fixture                                                                                                                                       |
| A cold or nondeterministic call                                   | Three warm-ups, then five measured runs that must be equal (the first Acorn parse enters 18,720,176, a warm one 18,713,225)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Fixtures with a lazily set global and with a varying count                                                                                                                             |
| The benchmark is folded away                                      | The raw module's measured export must enter a function besides itself (npm-compat's static Acorn lane is folded: 0.021 µs in `npm-compat-perf.json`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Fixture returning a constant                                                                                                                                                           |
| "O4" is the raw bytes, another pass sequence, or another Binaryen | The build fails unless `optimized` is `true` (`src/optimize.ts:328-340` returns unoptimized bytes otherwise). Build children start without any `JS2WASM_*` variable, since such a variable changes a build without a trace in its result: `JS2WASM_INLINE_HINTS` changes wasm-opt's arguments (`src/optimize.ts:787-801`), and `JS2WASM_EXEC_CENSUS` and `JS2WASM_ALLOC_CENSUS` change the ordinary pipeline's module (`polish/env-census-probe.log`). The O4 child's `PATH` starts with `<checkout>/node_modules/binaryen/bin`, so `which wasm-opt` (`:560`) finds the locked Binaryen 132.0.0. The result stores its path, `--version` and every warning verbatim; a warning list other than the program's expected one is refused (Acorn and the two Prepared micro modules: the skipped flatten pass, `:851`; `typed-ordinary`: none; `polish/micro-o4-warnings.log`). That also refuses the in-process fallback, which replaces a CLI result that fails validation and reports `optimized: true` with no warning (`:330-372`), for every program that expects one; for `typed-ordinary` it shows as an O4 difference. `compare.mjs` judges O4 apart from raw: the one cross-host O4 pair on record differs (`7983:52`, open question 4) | Stub `wasm-opt` on `PATH` that fails, and one that succeeds without the expected warning: build refused; version and warnings in the result                                            |
| The timed processes run other Node settings than the protocol     | `run.mjs` starts each group as `process.execPath`, then `TIMING_ARGV` (`--experimental-wasm-custom-descriptors --experimental-wasm-stringref`, `7981:43`), then the runner, with `NODE_OPTIONS` removed. The runner's children inherit exactly that (`fork` without `execArgv`, `:124-126`). A group that `run.mjs` started must record `TIMING_ARGV` as its `engineFlags` (`:156`); groups given to `--aggregate` need only agree with each other (the committed `c44cbb9c41` ones all have `[]`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Stub runner that reports its `execArgv` and `NODE_OPTIONS`; `--aggregate` over the committed groups                                                                                    |
| Noise, or two metrics mixed                                       | One tracked figure (thread CPU), wall and process CPU beside it, the noise floor beside every figure; no timing threshold                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Aggregation over the committed groups: 107.417 ms, 10.758 ms, −4.86 %; a two-control fixture for the floor                                                                             |
| A trend mixes machines                                            | Each result records CPU model and cores (`os.cpus()`), total memory, `ImageOS` and `ImageVersion`, Node, V8, the `wasm-opt` version and the `pnpm-lock.yaml` sha256 (precedents: `benchmarks/octane/run.mjs:117-118`, `scripts/issue-5807-linux-replay.mjs:117-118`). The site draws milliseconds and ratios one line per CPU model and Node version, entry counts as one line                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Report and publisher tests                                                                                                                                                             |
| The wrong bytes are timed or counted                              | A Prepared build with an abort body is refused (`requiredPreparedAbortBodies`, as the corpus script does for Acorn, `:251`): such a build reports success and traps. A Wasm lane is used only when its checks vouch for its sha256 (Acorn: a corpus report with 23 ASTs and 2 APIs; a fast program: the JavaScript reference's result); the two controls are the same bytes; the six groups agree on Node, V8, flags and lane hashes; two checkouts' results are compared only when their source hashes agree                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Refusal tests                                                                                                                                                                          |
| A hang                                                            | Each phase has a time limit (four times the upper end of its estimate) and runs as its own process group, killed whole; the job has `timeout-minutes: 30`. The summary names the failed phase and its exit code (corpus script: 1 on a wrong AST, 2 on a crash, `:362`, `:367`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | A child that never answers, killed at a 2-second test limit                                                                                                                            |
| The gate compares different programs                              | Only the compiler varies. The base worktree gets the head's copy of every source path in the program's registry row (Acorn: `tests/dogfood/` and `examples/native-messaging/`, which `acorn-corpus.mjs:139` and `:145` read from the checkout's root); the fast programs are compiled from the head's text. The two corpus reports must agree on `acornSha256`, `driverSha256` and every case's `sourceSha256` (`:320`, `:334-335`): a difference names the input the registry row misses. A base build that fails on the head's sources fails the lane with "split the PR": the compiler change first, the program change after it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Verdict tests                                                                                                                                                                          |
| The gate judges the wrong range                                   | Base is the merge-base with a fresh `origin/main`, as for the root-test selector (`ci.yml:124-127`: the runs of the PRs ahead in a group are cancelled when it merges). Allowances (`prepared-entries-allow-<program>:` with `count` and `reason`) are summed over the issue files changed in that range, so an unused allowance of a PR ahead also covers the PRs behind it: the gate guards the merged total                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Verdict tests                                                                                                                                                                          |
| The lanes pay different input costs                               | `parseSelf` builds the 230,975-character source on every call (`acorn-prepared-standalone-corpus.mjs:45-50`); the V8 lane reads it once outside the timed call (`acorn-prepared-paired.mjs:29-32`). Every report says so                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Report test                                                                                                                                                                            |
| A foreign or stale result reaches the site                        | Only an artifact whose commit is on main's first-parent line and whose job succeeded, as for #7616                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Publisher test                                                                                                                                                                         |

### Slices

Each slice gets its own issue file and allocator id at dispatch; its PR carries that file and sets it done. Checks that
can run only after a merge (slice 4's first two runs, slice 5's next deploy, slice 6's first 20 queue runs) go into this
issue's "Results" through the open docs PR, failures into a fix PR; this issue stays `ready` until they are in.

**Inputs**, committed with this plan under `plan/notes/7682-acorn/7986/` (174 KB, 138 KB of it group files):
`census-9f759c8dd0.tsv` (the lead's census: index, name, entries; 598 rows; slice 1 moved it, and it now lives in
`tests/fixtures/prepared-benchmark/`), `categories.mjs` (the lead's family table), `micro-tokenizer/` (`text.mjs`,
`lexer-untyped.mjs`, `lexer-scalar.ts`) and `paired-c44cbb9c41/` (six group files). A slice whose test reads one
moves it to `tests/fixtures/prepared-benchmark/`. Below, `M` is a worktree of main
`9f759c8dd0` and `M0` one of `28614f83`, each after `pnpm install --frozen-lockfile`; `/tmp/a` holds `M`'s Acorn build
(23/23, 2/2, `acorn.wasm` sha256 `01daa89294cd…`), made in `M` by
`node --max-old-space-size=8192 --import tsx tests/dogfood/acorn-prepared-standalone-corpus.mjs --out-dir /tmp/a`.

**Slice 1: census tool** ([#8014](./8014-wasm-entry-census-tool.md)). Needs the inputs only: startable now.

- Scope: the four `scripts/` files, `census:entries`, the test; a family for each of the 13 helpers the table misses.
- Acceptance: `npm test -- tests/issue-<id>-wasm-entry-census.test.ts` passes; it covers the first four soundness rows,
  finds no entered function `unclassified` in the TSV, and runs the size check (`collectFunctionSizes`).
  `pnpm -s census:entries /tmp/a/acorn.wasm --init __module_init --run parseSelf --expect 422 --tsv` equals the TSV
  after `grep -v '^#'` on both, and prints a time under 10 s on a 4-core box.
  `git grep -il 'acorn\|parseSelf' -- scripts/wasm-census` prints nothing; `pnpm -s check:orphaned-scripts` passes.
- Result: any standalone module's census in seconds (2.4 s here against about two minutes), equal to the lead's.

**Slice 2: benchmark command for Acorn.** Needs slice 1.

- Scope: `programs.mjs` with `acorn-self-parse`; `build`, `aggregate`, `compare`, `report`, `run` and `child-usage`;
  `benchmark:prepared`; the test. Options: `--program`, `--census-only`, `--compiler <checkout>` (default: this one),
  `--base <checkout>`, `--out`, `--aggregate <files> --control <lane>[,<lane>]`. Lanes: `head` (the O4 module),
  `head-copy` (the duplicate control) and `v8`; with `--base`, the controls are `base` and `base-copy` instead of
  `head-copy`. Groups as `7981:45`: the listed order rotated by 0, 1 and 2, each run forward and reverse.
- Acceptance: `npm test -- tests/issue-<id>-prepared-benchmark.test.ts` passes (soundness rows 5 to 10 and 13, the size
  check). `pnpm -s benchmark:prepared --program acorn-self-parse --census-only --compiler M --out /tmp/b` writes a
  result with raw sha256 `01daa89294cd…` and 18,713,225 entries, O4 10,824,362 entries, `wasm-opt version 132` and the
  flatten warning, wall time and peak RSS per phase with `wasm-opt`; O4 sha256 `26c7a8feb619…` on the lead's box
  (elsewhere: recorded, not failed). `pnpm -s benchmark:prepared --aggregate <the six group files> --control main`
  prints 107.417 ms and 10.758 ms thread CPU and −4.86 % (no floor: no duplicate).
  `git grep -l 'function median' -- benchmarks/prepared scripts/wasm-census` lists one file.
- Result: main's `result.json` and `result.md` from one command.

**Slice 3: fast programs.** Needs slice 2; their timing needs R-B1.

- Scope: `micro-tokenizer` in three variants. Each `driver.ts` ends with the text of the template literal
  `` `export function run(): number {\n  var text = ${JSON.stringify(TEXT)};\n  return +lex(text);\n}\n` ``, `TEXT` from
  `text.mjs`. `untyped` (Prepared): `driver.ts` starts with `import {lex} from "./lexer.mjs";` and a newline;
  `lexer.mjs` is `lexer-untyped.mjs`, also the JavaScript reference in V8. `typed` (Prepared) and `typed-ordinary`
  (`compile(source, { target: "standalone", fileName: "driver.ts" })`): one `driver.ts`, the text of `lexer-scalar.ts`
  followed by `run()`, so the two differ only in the pipeline (why one file: Measurement). Prepared builds take the
  corpus script's eight options (R-B2, or a test that parses its `compileMulti` call and asserts the third argument
  equals `build.mjs`'s). Remove `benchmarks/tokenizer/` and its test.
- Acceptance: `npm test -- tests/issue-<id>-prepared-fast-programs.test.ts` passes, the abort-body refusal included.
  `pnpm -s benchmark:prepared --program micro-tokenizer --census-only --compiler M` reports 166, 157 and 108 functions,
  14,575,460, 3,478,654 and 208,635 raw entries and 7049499269 for each variant, in under 60 s on a 4-core box.
  `git ls-files benchmarks/tokenizer tests/issue-3673-fast-tokenizer.test.ts` and
  `git grep -n benchmarks/tokenizer -- ':!plan'` print nothing;
  `git grep -c prepared-program-required -- benchmarks/prepared` reports at most one line.
- Result: the three variants measured in under a minute; the counts #7987 measures against.

**Slice 4: series job.** Needs slice 2; slice 3's programs join once landed.

- Scope: job `prepared-benchmark` (push to main and `workflow_dispatch`, as the workflow): all programs, three lanes;
  artifact `prepared-benchmark` (result, Markdown, group files, phase usage) kept 90 days, like the full IR measurement
  (`test262-sharded.yml:2381`); the table in the job summary. It fails only when the benchmark cannot be produced.
  `docs/ci-policy.md` §6. Rollback: a revert PR sets the job's `if:` to `false`; a red job does not stop the Pages
  refresh, because `promote-benchmarks` does not need it and dispatches its own deploy (`benchmark-refresh.yml:443`).
- Acceptance: `npm test -- tests/issue-<id>-prepared-benchmark-job.test.ts tests/issue-4130-npm-compat-promotion-fast-path.test.ts tests/issue-3915-main-push-queue-gate.test.ts tests/benchmark-lifecycle.test.ts`
  passes (the new test: guard, Node pin, timeout, artifact name and retention, no `needs` from `promote-benchmarks`; the
  others read the workflow). For the first two main runs, `gh run download <run> -n prepared-benchmark -D /tmp/ci`, then
  at that commit `pnpm -s benchmark:prepared --census-only --out /tmp/local`:
  `node benchmarks/prepared/compare.mjs /tmp/ci/result.json /tmp/local/result.json` prints `same` for every program's
  raw module, any O4 difference apart with both `wasm-opt` identities.
  `jq -e '.host.cpuModel and .host.imageVersion and .toolchain.wasmOpt.version' /tmp/ci/result.json` succeeds.
- Result: the figure #7682's acceptance reads (thread-CPU and wall ratio of one run on the runner), and wall time and
  peak RSS per phase on the runner, in this issue's Results, where slice 6 reads them.

**Slice 5: site.** Needs slice 4.

- Scope: the shared helper, the publisher (newest valid result per day into
  `benchmarks/results/prepared-benchmark-latest.json` and `-history.json` before `pnpm build:pages`), the deploy step,
  the page list, the performance section (thread CPU and wall per CPU model and Node; raw and O4 entries).
- Acceptance: `node --test scripts/prepared-benchmark-site.test.mjs scripts/test262-ir-pages-artifacts.test.mjs` passes.
  `git grep -l 'function mainLine\|function listAll\|function dailyMeasurements' -- scripts` lists one file. After the
  next deploy, `curl -fsS https://js2wasm.loopdive.com/benchmarks/results/prepared-benchmark-latest.json` names the
  newest measured main commit.
- Result: the performance page shows the ratio to V8 and the entries per parse over 90 days.

**Slice 6: gate lane.** Needs slices 3 and 4, and the answer to open question 1.

- Scope: `benchmark:prepared --gate`, raw modules only. Base: `git worktree add` at the merge-base, which after the
  lane's blob-less history fetch gets its blobs in one batch (a plain `git fetch` of it gets none:
  `polish/git-partial-probe.log`); the head's source paths over it (Soundness); the head's `node_modules` linked, or
  `pnpm install --frozen-lockfile` on a lockfile change; census, `compare.mjs` with allowances. The lane, its test,
  `docs/ci-policy.md` §7. Which programs, and builds in sequence or side by side, follow from slice 4's numbers: side by
  side, two compiles of 3.6 GB peak each (review's figure) share the runner's 4 vCPUs (`docs/ci-policy.md:1313`).
- Acceptance: `npm test -- tests/issue-7551-job-skip-propagation.test.ts tests/issue-4130-npm-compat-promotion-fast-path.test.ts tests/issue-<id>-prepared-census-gate.test.ts`
  passes. `pnpm -s benchmark:prepared --gate --program micro-tokenizer --compiler M0 --base M` exits 1 and names a rise
  of 570,626 entries for `untyped` (15,146,086 against 14,575,460); with `--compiler M --base M0` it exits 0. The median
  duration of `quality` over the first 20 `merge_group` runs with the lane, from
  `gh api repos/loopdive/js2/actions/runs/<run>/jobs`, is at most 5 minutes (`7563:143`); if not, a revert PR limits the
  lane to the fast programs.
- Result: a PR that raises a raw entry total without an allowance is parked; main's total never rises unseen.

### Acceptance criteria

The issue is done when its slices are done, slice 6 as open question 1 decides. Across all slices:

- Correctness: every run checks Acorn's 23 exact ASTs and 2 public APIs on each module it builds (raw, and O4 except
  under `--gate`) before it counts or times, and stops when one fails.
  `git diff --stat <slice base> -- src tests/dogfood/acorn-prepared-paired.mjs` is empty for every slice PR, so the ES5
  edition on the IR path and the JS-environment output stay unchanged; the corpus script changes only by R-B2.
- Code quality: one instrumenter, one family table, one aggregation, one verdict function, one main-line artifact
  lookup; no program name under `scripts/wasm-census/`; no second paired runner; the compile options in one place (R-B2)
  or pinned equal by a test. Every new file at or under 200 lines and every function at or under 60, checked in each
  slice's test (the size budgets cover only `src/`, and `pnpm lint` does not reach `benchmarks/`);
  `npx prettier --check` on the new files and `check:orphaned-scripts` pass without a baseline change.

## Open questions

1. **Does the entry total gate in the merge queue?** (project lead) It parks any PR that raises a program's total
   without an allowance, other lanes' correctness fixes included, makes Acorn's 23 ASTs and 2 APIs a queue requirement,
   and splits a PR whose program change the base compiler cannot build. Default: gate every program if slice 4's numbers
   keep `quality`'s median within 5 minutes (`7563:143`; one more runner at peak, `7563:121-128`); otherwise the fast
   programs, and the post-merge job fails when Acorn's total rises without an allowance. Slices 1 to 5 do not wait.
2. **Which metric and median do #7981, #7983 and #7984 report?** (Session B, asked on 2026-12-15) B's 21:08 comments say
   "paired warm wall" and "warm medians", median unnamed. Default: compare them only with our wall column, once named.
3. **R-B1 and R-B2** (Session B). Defaults: the fast programs are counted, not timed; slice 3's equality test.
4. **O4 pin** (Session B, asked on 2026-12-15): can B's O4 bytes be compared with ours, the locked Binaryen's
   flatten-less sequence from `optimizeBinaryAsync`? Default: O4 hashes are compared within one host only.
5. **Counts inside a function** (project lead). The [facts design](../design/2026-12-15-prepared-program-facts.md) wants
   hits of `__get_with_property_read_base` and of receiver layouts counted "with #7986's entry census". Default: entries
   only (that helper: 1,212,606 per parse, TSV); a counter for hits inside a function is its own issue.
6. **Inputs** (project lead). Default: the lead commits `scratch/7986-revise/notes-7986/` with this plan ("Inputs").
