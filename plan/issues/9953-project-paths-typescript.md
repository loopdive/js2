---
id: 9953
title: "Keep same-named project files distinct and run TypeScript's core, path and semver units"
status: in-progress
created: 2026-12-27
updated: 2026-12-27
priority: high
reasoning_effort: high
feasibility: medium
task_type: bugfix
area: ir
goal: npm-library-support
related: [3995, 9350, 9949]
---

# Project paths and TypeScript 5.9.3

At `5d49e835797fd`, an entry `./base64.ts` importing
`../../../base64.ts` fails with "duplicate normalized source name".
The on-disk files differ, but both reach the virtual root as
`base64.ts`. This stopped all seven TypeScript unit files in the
expanded adapter. Renaming a generated file would hide a compiler fault.

## Implementation Plan

- In `src/resolve/keyed-project-graph.ts`, widen the project graph's
  virtual root only when parent-relative names collide. Build keys and
  resolved edges from the same directory. Keep the existing spelling for
  unaffected projects and keep rejecting ambiguous in-memory maps.
- Test nested imports of multiple same-named files and an unaffected graph
  in `tests/issue-9953-project-paths.test.ts`. Check standalone and linear
  memory against the same numeric answer.
- In `tests/dogfood/typescript-upstream-suite.mjs`, take declaration bodies
  from the release by syntax spans, use its own table expansion, and supply
  callable assertions with strict Boolean comparisons. Use the independent
  pinned npm tarball for Node. Preserve the four existing files and all
  callbacks of the three additions. Check the original static inventory
  separately from expanded callback counts.
- Update the pin, strict report gate and opt-in integration checks.
  Measure all 676 dynamic version-range rows against the npm package
  separately from compiler, setup and test-framework costs.


## Validation on 2026-12-27

On the original branch, both versions of the nested-file test threw
`duplicate normalized source name`. With the fix, standalone and linear
memory both returned 4140. The keys of a graph with a distinct parent
file stayed unchanged. A separate local combination with #9949 preserved
all three source-map entries and returned 1122 for explicit resolution
edges to `value.ts` and `value.js` from `a/b/value.ts` on both targets.
This is after resolution. When TypeScript's resolver itself chooses the
TS file for a JS specifier, the graph has only one target. That separate
on-disk experiment returned 1111. This change leaves that policy alone.

The project, package and adapter suites passed 32 tests. The extra strict
Prepared entry suite still fails its assertion at
`tests/test262-prepared-entry.test.ts:631`. A control using the original
project graph code at `5d49e835797fd` also accepted the JavaScript
assignment `var x = 1; x = "a";` with no diagnostics. No verdict changed
there. Typecheck, Biome lint, Prettier and `git diff --check` passed.

All seven module failures before the fix shared this worker diagnostic,
with the checkout prefix removed.

```text
TypeError: test262 prepared entry: duplicate normalized source name
TypeError: test262 prepared entry: duplicate normalized source name
    at invalidRequest (src/test262/test262-prepared-entry.ts:148:9)
    at sourceGraph (src/test262/test262-prepared-entry.ts:217:32)
    at present (src/test262/test262-prepared-entry.ts:619:22)
    at compileMulti (src/test262/test262-prepared-entry.ts:1121:10)
    at compileWith (src/ir-option/compile.ts:393:5)
    at compileOnStoredImage (src/ir-option/on-stored-image.ts:27:28)
    at compileOnIrPath (src/ir-option/compile.ts:418:55)
    at async onChosenPath (src/index.ts:1313:18)
    at async main (tests/dogfood/upstream-suite-compile-worker.mjs:117:14)
```

## Dynamic version-range check

From the six tables in TypeScript 5.9.3's `semver.ts` unit file, supply
each of 676 range and version strings after instantiation. For every row,
construct a fresh `VersionRange` and `Version` and call `range.test(version)`.
Check each answer against the upstream Boolean. All 676 agreed on all
three engines, 311 true. V8 used the unmodified npm package. The two
Prepared builds used the harness's release-source projection with
`compilePreparedBenchmark` and O4. Neither needed a host import.

Node 25.9.0, ARM64. Four processes, rotating order, 32 warmup batches
then 80 timed batches per process. Timings in ms per batch of 676. For
each metric take the median per process, then the median of those four.
The paired ratios use V8 time divided by the Wasm time in the same round.
The machine was busy enough that separately aggregated times and paired
ratios rank the backends differently. No backend winner follows.

| Metric | V8 | WasmGC | Linear |
| --- | ---: | ---: | ---: |
| Compiler, one build | — | 5331.69 | 4164.67 |
| O4, one build | — | 964.68 | 916.06 |
| Module bytes | — | 252770 | 356874 |
| Wasm module compilation | — | 0.876 | 0.998 |
| Instantiation and initialization | — | 1.147 | 0.170 |
| Input transfer | — | 3.727 | 3.515 |
| First batch | 6.859 | 20.746 | 9.597 |
| Warm batch | 0.295 | 1.100 | 1.037 |
| Paired speed relative to V8 | 1.000 | 0.311 | 0.291 |

A control loop returning and checking the expected answers took 0.006 ms
warm. This includes neither the assertion framework nor a full compiler
invocation. The catalog's 45-minute CJS compile timeout and 120-second
`transpileModule` harness timeouts remain separate open problems.

## Original TypeScript units

On the project with colliding paths, all seven modules failed to compile,
leaving 0 of 731 callbacks passing in Wasm. After the graph fix all 731
passed on both Node and standalone WasmGC, with seven validated modules
and no missing file results. Node uses the pinned TypeScript 5.9.3 npm
tarball. Wasm uses the corresponding release's declaration bodies.
The tests themselves come from commit
`c63de15a992d37f0d6cec03ac7631872838602cb`.

| Original unit | Callbacks passed on each engine |
| --- | ---: |
| base64 | 1 |
| comments | 3 |
| compilerCore | 11 |
| convertToBase64 | 5 |
| parsePseudoBigInt | 5 |
| paths | 14 |
| semver | 692 |

The published adapter selected four files with 14 callbacks. The seven
files have 55 direct registrations and six theory tables adding 676 rows.
The static inventory counts 1,761 registration patterns in 256 files.
That leaves 1,706 patterns across 249 deferred files. Static sites and
expanded callbacks have different denominators.

Before summarizing, compare callbacks in order and require matching
counts, names and status vector lengths. Reject any unmeasured file,
missing or duplicate compilation detail, or module-level error, including
an unhandled rejection. Negative controls include a failing 693rd semver
callback in Wasm while all 692 expected callbacks pass. The shared
summarizer and the other package adapters are unchanged.

Run the seven modules with
`DOGFOOD_TYPESCRIPT_UPSTREAM_SUITE=1 pnpm exec vitest run --maxWorkers=1 tests/dogfood/npm-small-upstream-suites.test.ts`.

## Removing an unused dependency from the test adapter

Only `convertToBase64.ts` needs the Buffer-backed comparison from
`sys.ts`. After removing it from the host-free `base64.ts` projection,
that test module fell from 5,601,610 to 1,543,981 bytes. The other six
kept their sizes. Total for the seven modules fell from 19,790,473 to
15,732,844 bytes (−20.5%). Both opt-in reports contain identical results
for all 731 named callbacks. The second integration test finished in
403 seconds. Summed compiler times were 282.133 and 377.605 seconds on a
busy machine, so the measurements show a size reduction only.

The two complete reports passed the final report gate on replay. The
additional per-file checks were tested against raw results for semver,
compilerCore and paths, plus intentionally mismatched registrations.
