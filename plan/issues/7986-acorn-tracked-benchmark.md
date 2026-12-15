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
related: [7981, 7983, 7984, 7985, 7991, 7992, 7993, 7551, 7563, 7616, 5336, 3915]
assignee: "ttraenkler/claude-perf"
---

# #7986 — Tracked benchmark: paired Acorn timing, call census and a micro-tokenizer, in CI

Child of [#7682](./7682-acorn-at-v8-optimizing-tier-speed-on-the-ir-path.md), whose goal is a ratio: how much slower
compiled Acorn parses than Acorn in V8. Today that ratio is measured by hand: Session B on its host and the lead on
a shared box start the timing groups one by one and work out the medians outside the repository, and the call counts
come from scratch scripts. This issue puts the measurement into the repository and into CI. One command builds Acorn
on the Prepared path (the whole-program front door, `wholeProgram: { kind: "prepared-program-required" }`), checks
that it still parses correctly, counts the function entries of one parse (the _call census_: 22,111,720 on main
`9eaea0239f`) and times it against V8. CI records the result per measured main commit, the site shows the trend, and
a lane of the merge queue can refuse a change that makes a parse enter more functions (open question 1). No file
under `src/` changes.

## Problem

"How many function entries does one warm self-parse cost on main?" was answered four times on 2026-12-15, each
time by the lead, by hand, with 18 scratch scripts and about two minutes per run (the lead's figure):

| Main | Entries per warm parse | Source |
| --- | ---: | --- |
| `28614f83` | 25,178,519 | `perf-main-28614f83/.tmp/census/census.json`, 15:45 UTC |
| `c15b745da0` | 22,685,107 | `perf-main-c15b745d/.tmp/census/census.json`, 16:28 UTC |
| `9eaea0239f` | 22,111,720 | `perf-main-9eaea023/.tmp/census/census.json`, 16:54 UTC; reproduced by probe |
| `c44cbb9c41` | 21,797,346 | `perf-main-c44cbb9c/.tmp/census/census.json`, 17:25 UTC; reproduced by probe |

Nobody else can produce the next row, and nothing would notice a row that goes up. Why:

| What exists (main `9eaea0239f`) | What is missing |
| --- | --- |
| `tests/dogfood/acorn-prepared-standalone-corpus.mjs` builds Acorn 8.16.0 on the Prepared path and compares 23 ASTs and 2 public APIs with native Acorn | Nothing runs it: no `package.json` script, no workflow. The one vitest case that compiles Acorn on this path is opt-in (`tests/dogfood/acorn-prepared.test.ts:175`, `ACORN_PREPARED` is set nowhere in `.github/`). A merge can break the build unseen |
| `tests/dogfood/acorn-prepared-paired.mjs` (Session B) runs one _paired group_ (lanes take turns inside each block, so machine noise hits all of them) | The six groups, the medians, the change against a control and the ratio to V8 are computed by hand. Two readings of "group median" give 108.7 ms and 110.0 ms from the same six files |
| The lead's census (`.tmp/acorn-plan/census-helpers/`, 1,699 lines) | Not in the repository. It rewrites `wasm-opt --print` text, so it depends on Binaryen 132's layout. Its table of helper families named every helper at `68cde243` (2026-12-14); at `c44cbb9c41` (2026-12-15) 1,111,242 entries fall outside it. It finds Acorn's own functions through a hand list and a parse of Acorn's source (`report.mjs:30-33`) |
| CI times Acorn after every merge (`npm-compat-refresh.yml`) | On the ordinary pipeline, with `ecmaVersion` 2022 and its own protocol of 9 rounds in one process (`scripts/generate-npm-compat-report.mjs:554`, `:1118-1158`): 105.1 ms against 7.27 ms, paired ratio 14.4, for `9eaea0239f` (CI artifact `16904938659`, 2026-12-15 16:45 UTC). The parent's acceptance names this lane "compiled through the Prepared IR path"; it is not |

## Measurement

Probes are in `.tmp/acorn-plan/plans/scratch/7986/`; evidence per row in `.tmp/acorn-plan/plans/7986.notes.md`.
Lead's 4-core shared box, 2026-12-15, Node v22.23.5 unless stated.

**Counting by rewriting the binary** (one counter per function, inserted after the locals of each body):

| Module | Functions | Entries per warm parse | Against the lead's census of that commit | Time |
| --- | ---: | ---: | --- | ---: |
| raw, `9eaea0239f` | 1,426 | 22,111,720 | 0 of 1,426 functions differ | rewrite 24 ms, whole run 1.9 s |
| same, Node v24.22.3 | 1,426 | 22,111,720 | 0 differ | - |
| raw, `c44cbb9c41` | 1,428 | 21,797,346 | 0 of 1,428 differ | about 2 s |
| O4 (after `wasm-opt -O4`), `9eaea0239f` | 875 | 13,112,995 | no census of an O4 module existed | 2.8 s with the raw one |
| O4, `c44cbb9c41` | 877 | 12,798,621 | - | - |

The micro-tokenizer modules the lead built at `28614f83` count the same way: 15,146,086 entries per run untyped on
the Prepared path, 3,478,654 typed, 208,635 typed on the ordinary pipeline (O4: 4,869,545 / 1,643,525 / 189,645).

**Timing as it stands.** None of these was produced by a repository command.

| Host, main | Wasm warm wall | V8 | Ratio | Duplicate control | Source |
| --- | ---: | ---: | ---: | --- | --- |
| Session B's host, `5c680742` | 42.1 ms | 3.95 ms | 10.7 | +0.71 % | `plan/issues/7983-prepared-compact-ordinary-records.md:56-64` |
| lead's box, `28614f83` | 108.7 ms | 10.6 ms | 10.2 | -3.9 % to +6.5 % per group, median +0.35 % | six group files, re-aggregated by probe `probe-aggregate.mjs` |

**Time per phase.** The CI column is an estimate: Session B's times scaled by 1.8, the ratio of native Acorn's
time for its own source on the GitHub runner (7.27 ms) and on that host (3.95 ms). Slice 4's first run replaces
it: the result records each phase.

| Phase | Measured | CI estimate |
| --- | --- | ---: |
| Prepared compile with the 23 + 2 checks | 34-55 s on B's host (`7983:52`, `7981:39`); 167 s on the lead's shared box (`report.json`) | 60-100 s |
| O4 | 33-38 s on B's host (same two lines); 48-71 s on the lead's box (`build.log`) | 60-70 s |
| census, raw and O4 | 2.8 s (probe); the text rewrite took about 2 minutes | under 5 s |
| six paired groups, three lanes | 81 s (file times of the lead's run) | 50-70 s |
| job setup | 36 s per job in the queue (`plan/issues/7563-quality-job-under-five-minutes.md:113`) | 36 s |
| whole post-merge job | - | 4-6 min |

## Implementation Plan

### What changes

1. **A census tool** for any standalone module: add one counter per function to a copy of the binary, run the
   measured export, report entries per function and per helper family.
2. **A benchmark command** over a small registry of programs. For each program it builds with a chosen
   checkout's compiler, verifies, optimizes, verifies again, counts (raw and O4) and, for Acorn, runs Session B's
   six paired groups and aggregates them. It writes one JSON file and one Markdown table to paste.
3. **Fast programs**: the lead's micro-tokenizer (untyped and typed) and one array program for #7992. Seconds to
   compile, so a developer measures before pushing.
4. **CI records**: a job in the existing benchmark workflow uploads the result as an artifact of the commit. The
   Pages deploy publishes the newest result of each day.
5. **CI gates**: a lane of `quality` compiles base and head in the same job and fails when a program's raw entry
   total rises without an allowance. Timing is recorded, never gated.

### Where it lives

New files. All of it is tooling outside `src/`: no IR layer is touched, and the only imports from `src/` are the
three entry points named under "Reused".

| File | One concern |
| --- | --- |
| `scripts/wasm-census/instrument.mjs` | `instrumentEntries(bytes) -> { binary, functions }` and `functionNames(bytes)`: the binary rewrite. Pure |
| `scripts/wasm-census/count.mjs` | `countEntries(bytes, { init, run, expect, warmups = 3, repeats = 5 })`: instantiate, warm, measure; every repeat must be identical |
| `scripts/wasm-census/families.mjs` | The family table (data, ported from the lead's `categories.mjs`) and `summarize(functions)`. Two general fallbacks: a name that starts with `__` or `native-realm:` and matches no rule is `unclassified`; any other unmatched name is `program` |
| `scripts/wasm-entry-census.mjs` | Command line over the three (`package.json`: `census:entries`) |
| `benchmarks/prepared/programs.mjs` | The registry: name, sources or builder, pipelines (`prepared`, `ordinary`), measured export, expected result, JavaScript reference |
| `benchmarks/prepared/build.mjs` | Build one program with the compiler of one checkout (Acorn: that checkout's corpus script, which imports the compiler relative to itself, `:228-229`; the fast programs: that checkout's compile entry); O4; verification |
| `benchmarks/prepared/aggregate.mjs` | Pure: six group documents -> lane medians, paired change, noise floor, ratio |
| `benchmarks/prepared/compare.mjs` | Pure: two results and an allowance -> the gate's verdict |
| `benchmarks/prepared/report.mjs` | Result -> Markdown table |
| `benchmarks/prepared/run.mjs` | The command (`package.json`: `benchmark:prepared`): options, child processes, files |
| `benchmarks/prepared/micro-tokenizer/` | `lexer-untyped.mjs`, `lexer-scalar.ts`, `text.mjs`, moved unchanged from the lead's scratch |
| `benchmarks/prepared/array-walk.ts` | Fill, sum, push/pop, index loop; values from a permutation, not from the index (the #3898 rule in `benchmarks/suites/arrays.ts`). Shared with #7992's first slice: whichever starts first adds it |
| `scripts/lib/main-line-artifacts.mjs`, `scripts/prepared-benchmark-site.mjs` | Slice 5: the generic artifact lookup, and the publisher that uses it |
| `tests/issue-7986-wasm-entry-census.test.ts`, `tests/issue-7986-prepared-benchmark.test.ts`, `scripts/prepared-benchmark-site.test.mjs` | Tests |

Changed files:

| File at `9eaea0239f` | Change |
| --- | --- |
| `package.json` scripts (`census:async` is at `:147`, `benchmark:acorn*` at `:224-229`) | `census:entries` (plain `node`) and `benchmark:prepared` (`node --max-old-space-size=8192 --import tsx`, the form the corpus script asks for at `:4`) |
| `.github/workflows/benchmark-refresh.yml` | New job `prepared-benchmark` beside `measure-and-gate` (`:42`), with its guard (`:43`) and `env.NODE_VERSION` (`:27`). `promote-benchmarks` (`:261-266`) does not need it. When the new job fails, `deploy-pages.yml:44-48` skips the deploy that follows this workflow; the promote job dispatches its own (`:443`) |
| `scripts/test262-ir-site-measurements.mjs` | `mainLine` (`:34`), `listAll` (`:43`), `producingRun` (`:53`) and `dailyMeasurements` (`:199`) move to the shared helper; the workflow name (`:56`) and the job name (`:27`) become fields of its `KINDS` (`:181`) |
| `.github/workflows/deploy-pages.yml` | The fetch step (`:136-144`) also runs the new publisher |
| `scripts/build-pages.js` | Two file names join the list at `:564-572` |
| `website/public/benchmarks/performance.html` | One section with a `<trend-chart>` |
| `.github/workflows/ci.yml` | Matrix `:88-94` gets the lane `prepared-census`, with one step; the fetch step at `:122` includes it; the new script test joins the list at `:901-906` |
| `tests/issue-7551-job-skip-propagation.test.ts` | The expected lane set (`:465`) gains `prepared-census` |
| `docs/ci-policy.md` | §6 (`:1094`; its first paragraph, `:1096-1100`, still describes a PR A/B that `benchmark-refresh.yml:221-225` removed) and §7 describe the job and the lane |

Reused unchanged: the corpus script (spawned in compile mode, then with `--wasm` on the O4 file and its own
`--out-dir`, because both modes write `report.json`, `:332-346`); the paired runner (spawned once per group);
`optimizeBinaryAsync` (`src/optimize.ts:301`, `{ level: 4, preserveNames: true }`); `compileMulti`
(`src/test262/test262-prepared-entry.ts:738`) and, for the ordinary-pipeline reference lane, `compile`
(`src/index.ts:1248`); `changeSetNumericAllowances` (`scripts/lib/change-scope.mjs:228`); `<trend-chart>`
(`website/components/trend-chart.js`).

Not carried over: the text rewrite; the Acorn name list (the two fallbacks find the same 398 functions and
936,064 entries on both commits, probe `family-shape.mjs`); the call-site, allocation and key counters of the
lead's census (they stay analysis tools; Binaryen's API can read the module with
`readBinary(bytes, binaryen.Features.All)` if they are wanted later).

One repetition stays: the eight compile options of the corpus script (`:232-241`) are restated in `build.mjs` for
the fast programs, because that script runs its `main` on import (`:365`).

Request to Session B (R1; only the timing of the fast programs waits for it): let `measure` in
`tests/dogfood/acorn-prepared-paired.mjs` (`:18-73`) take the measured export and the expected result as
parameters, and accept a JavaScript reference that is not the pinned Acorn. Today `:26`, `:38-39` and `:51-54` fix
the Acorn hash, `parseSelf` and 422. With nothing set the file must behave as it does now.

### Soundness

| Hazard | What the design does | Pinned by |
| --- | --- | --- |
| The counters change what the module computes | The rewrite adds one memory, one export and a stack-neutral prefix per body. No index of a function, type, global or local moves | Text fixture with known calls: counts `{ leaf: 10, twice: 5, never: 0, run: 1 }`, same result with and without counters (probe `fixture-wat.mjs`) |
| A count is taken on other bytes than the ones checked and timed | The census reads the artifact files themselves: the raw file whose hash is in the corpus report (`:336`), and the O4 file whose hash is in that file's replay report and in the paired runner's receipts (`acorn-prepared-paired.mjs:21`, `:64`). The timed lanes are the O4 files, as in `7981:41-52` | Aggregation test: differing hashes are refused |
| An encoding the reader does not know | It throws on an unknown local type, on imports, on an existing memory and on a custom section that addresses code by byte offset (`metadata.code.*`; today's modules carry only `name`) | Four refusal tests |
| The call is not warm, or not deterministic | The first parse differs (22,119,198). Three warm-ups, five measured calls, all must be equal | Fixture with a lazily set global |
| The family table goes stale | `unclassified` is listed by name in every report; the gate uses totals only | Family test; the report test shows the list |
| A per-family rule blocks a good change | #7981 raised the own-property search by 37,432 entries while the fused read fell by 1,930,432 (`plan/issues/7981-prepared-receiver-layout.md:72`). Only totals are gated | Verdict test with that shape |
| The benchmark is folded away | A folded call still returns the right result and would read as a large fall, which a gate that only forbids rises lets through (npm-compat's static Acorn lane is 74 bytes and 0.029 µs today). A measured call that enters only its own export in the raw module fails the run | Fixture that returns a constant |
| Timing noise is read as a change | A duplicate lane of the same bytes gives each run's noise floor; it is printed beside every paired figure. No timing threshold exists | Aggregation test on synthetic groups with hand-computed medians |
| Wrong artifacts are timed | A Wasm lane is timed only when a corpus report vouches for its hash (all ASTs, both APIs); the two controls must be the same bytes; all groups must agree on Node, V8, flags and lane hashes | Refusal tests |
| Two different programs are compared | A result carries the hash of its sources (for Acorn the two hashes of the corpus report, `:334-335`). Different hashes: not compared, and the job summary says so | Verdict test |
| The gate judges the wrong range | Base is the merge-base with a fresh `origin/main`, like the root-test selector (`ci.yml:122`), and allowances are summed over the issue files changed in the same range. The base compiler runs from a second worktree of that commit with the head's `node_modules`; when the lockfile differs it gets its own install | Verdict test; the lane test |
| A foreign or stale result reaches the site | Only an artifact whose commit is on main's first-parent line and whose job succeeded, as for #7616 | Publisher test |
| The Wasm lane pays for its input, V8 does not | `parseSelf` builds the 230,975-character literal on every call (`acorn-prepared-standalone-corpus.mjs:45-50`; pieces of 10,000 units, `src/runtime/wasmgc/values/string-literal-bodies.ts:29`); the V8 lane reads the source once outside the timed call (`acorn-prepared-paired.mjs:29-32`). Each result says so; figures from before and after #7993 are not compared | Footnote in the report test |

### Slices

One PR per slice. Slice 1 carries this issue; each later slice takes its own id from the allocator when it starts.

1. **Census tool** (startable today, no dependency). The four files under `scripts/`, the first test file.
   Result: on the saved modules of `9eaea0239f` (`perf-main-9eaea023/.tmp/acorn-perf/`) the tool reports
   22,111,720 for the raw one, equal to the lead's census function by function, and 13,112,995 for O4 (this
   session's probe), in seconds. The eight helpers outside the table at `c44cbb9c41` get a family after their
   definitions are read.
2. **Benchmark command for Acorn.** `programs.mjs` with `acorn-self-parse`, `build.mjs`, `aggregate.mjs`,
   `report.mjs`, `run.mjs`, the second test file. Options: `--program`, `--census-only`, `--compiler <checkout>`,
   `--base <checkout>` (adds the base as the two control lanes and prints the paired change), `--out`. The six
   groups are those of `7981:41-52`: the listed order rotated by 0, 1 and 2, each once forward and once reverse.
   Result: a `result.json` and a `result.md` for main, produced by one command. One-time cross-check: the
   aggregation applied to the lead's six group files gives 108.665 ms and 10.642 ms.
3. **Fast programs.** The micro-tokenizer (untyped and typed on the Prepared path, typed on the ordinary pipeline
   as the reference) and `array-walk`. Counted now. Timed once Session B's runner can measure another export
   (request R1 above); no second runner is written. Result: `--program micro-tokenizer-untyped
   --census-only` answers in under 15 s (estimate: 6.4 s compile in the lead's `build.log`).
4. **CI records.** The job in `benchmark-refresh.yml`: run the command on the pinned Node with the two flags of
   Session B's protocol (that workflow already passes both, `package.json:283`), upload artifact
   `prepared-benchmark` (90 days, like the daily IR measurement), print the table in the job summary. It fails
   only when the benchmark cannot be produced. `docs/ci-policy.md` §6. Result: phase times and peak memory on the
   runner; a re-run of one commit gives the same module hash and the same totals.
5. **Site.** The shared lookup helper, the publisher (newest valid result of each day, into
   `benchmarks/results/prepared-benchmark-latest.json` and `-history.json` before `pnpm build:pages`), the chart.
   Result: the performance page shows the ratio to V8 and the entries per parse over the retention window.
6. **Gate** (after the lead's decision, open question 1). The head's command builds raw modules with the
   compiler of the merge-base and with the compiler of the head, counts both and runs `compare.mjs`. A rise needs
   `prepared-entries-allow:` with `count` and `reason` in the frontmatter of an issue file the PR changes. No
   stored baseline, no artifact lookup, no new required check. It is turned on only if slice 4's numbers put the
   lane inside the 5-minute bound of `quality` (`7563:143`); it adds one runner at the queue's peak (`7563:121-128`).
   If it does not fit, only the fast programs gate in the queue and Acorn's total is checked after the merge.

### Acceptance criteria

Correctness:

- `tests/issue-7986-wasm-entry-census.test.ts` and `tests/issue-7986-prepared-benchmark.test.ts` cover every row
  of the soundness table; `scripts/prepared-benchmark-site.test.mjs` and
  `scripts/test262-ir-pages-artifacts.test.mjs` pass after the helper moves.
- Every benchmark run checks Acorn's 23 exact ASTs and 2 public APIs on the raw and on the O4 module before it
  times anything, and stops when one fails. From slice 4 on, CI does that for main.
- No file under `src/` changes in any slice (`git diff --stat <base> -- src` is empty). So the test262 ES5 edition
  on the IR path and the JS-environment output are unchanged by construction.
- The corpus script and Session B's two files are unchanged.

Performance (this issue moves no counter; these are properties of the measurement):

- The census totals equal the lead's text-rewrite census for the same module, function by function, and one
  count takes under 10 s on a 4-core box (probe: 1.9 s; before: about 2 minutes).
- Two CI runs of one commit report the same raw module hash and the same raw and O4 totals.
- Every timing figure is published with commit, date, Node and V8 version, flags and its duplicate-control spread.
- With the gate on, `quality`'s median in the merge queue stays at or under 5 minutes.

Code quality:

- One instrumenter, one family table, one aggregation function, one verdict function. No benchmark name in
  `scripts/wasm-census/`. No second paired runner.
- Each new module under 200 lines and no function over 60 (the repository's budgets, 1,500 and 300, bind only
  `src/`). `check:orphaned-scripts` passes without a baseline change.
- After slice 5, `mainLine`, `listAll` and `dailyMeasurements` exist once.
- Nothing benchmark-specific enters the compiler. The scratch tool's Acorn name list and text rewrite are not
  ported. The stale A/B paragraph of `docs/ci-policy.md:1096-1100` is removed.

## Open questions

1. **Does the entry total gate in the merge queue?** It parks any PR that raises it without an allowance,
   including correctness fixes of other lanes. The alternative is a red job after the merge. Project lead; the
   proposal goes to coordination PR #7526 with slice 4's numbers.
2. **Which measurement judges #7682?** Its acceptance (`7682:33-36`) names the npm-compat lane, which measures the
   ordinary pipeline. Re-point it to this benchmark, or give that lane a Prepared twin? Project lead.
3. **Flags and Node for the tracked series.** Session B's protocol passes `--experimental-wasm-custom-descriptors
   --experimental-wasm-stringref` on Node 25.9.0; the module also parses without them (probes on Node 22.23.5
   and 24.22.3; the lead's timing on 25.9.0); the workflow pins 25.7.0. Session B (do the flags change the
   result?) and the workflow's owner (which pin).
4. **Which group median do the tables of #7981 and #7983 use**, the 30 samples or the 15 block medians? The
   plan takes the samples (it reproduces the lead's 108.7 ms). Session B.
