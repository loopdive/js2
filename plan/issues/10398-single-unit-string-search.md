---
id: 10398
title: Search for single UTF-16 units without checking a substring
status: done
completed: 2026-12-28
created: 2026-12-28
sprint: current
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: string
goal: npm-library-support
related: [9426, 9490, 10244]
---

## Measurement

The earlier strip-ansi O4 module 7b0b949f3afb called StringIndexOf 23 times in
11 dynamic operations. The package checks four single-unit separators. Chalk
checks escape and newline, and string-width tests two control characters.
In the unchanged standalone dynamic driver on fd71c6b87 (Node 25.9.0),
strip-ansi 8.0.0 took 0.275 µs/op against 0.055 for Node. These initial
samples vary substantially. The end-to-end comparison needs paired runs.

## Implementation Plan

- Inspect the post-conversion StringIndexOf operation in
  `src/ir/passes/read-flat-strings.ts` and
  `src/runtime/wasmgc/values/string-index-of-body.ts`. Preserve the method,
  receiver, RegExp checks, argument evaluation and clamping. Handle lone
  surrogate units as UTF-16 code units.
- Reuse `find` and the shared search machinery in
  `src/runtime/wasmgc/values/sequence-scans.ts` for the one-unit case.
  Avoid duplicating loops. Keep empty, nontrivial and unknown needles
  correct. If a length branch costs more than it saves, specialize proven
  calls or share the scan of several pure tests.
- For a literal unit, bind `js.object.string-index-of-unit` to the typed
  string rows in `src/backend/wasmgc/resources/native-string-unit-rows.ts`
  with the declaration, manifest and effects in
  `src/ir/runtime/ordinary-object-callables.ts`,
  `src/ir/runtime/contracts/manifest.ts` and
  `src/ir/analysis/runtime-operations.ts`. Check the guarded reuse
  behavior of `tests/issue-9426-repeated-string-split.test.ts` as well.
- Compare both standalone backends against Node in
  `tests/issue-10398-single-unit-string-search.test.ts` including slices,
  misses, positions, mutation, coercions, exceptions and method overrides.
- Compare unchanged dynamic package drivers in several balanced groups
  with equal checksums, reporting module size, compilation, startup and
  warm time independently. Keep only changes with demonstrated value.

## Result

The pass selects a typed scan only after ordinary StringIndexOf has been
resolved. A one-unit literal and a nonpositive constant start allow the
shared `find` scan over the full string or slice. The receiver stays a native
string, and the needle becomes an i32. The call stays in its original
branch. A repeated guarded search still reuses the saved result.
Unknown starts, positive starts, diagnostic strings, empty needles and
longer strings keep the substring search. This uses the existing linear
SIMD and WasmGC scan implementations.

The emitted strip-ansi module has four direct calls with units 27, 155,
157 and 156. The separate counter run on the optimized binaries found 23
ordinary searches before and 23 single-unit searches after, with checksum
33 in both runs. The remaining substring helper serves dynamic needles.
Combining adjacent tests would require a set scan and a proof that no
intervening code observes the intermediate answers.

## Validation on 2026-12-28

Run the unchanged npm compatibility driver separately for each package
on fd71c6b87 and the patch with Node 25.9.0, one Binaryen thread and a
2,560 MiB Node heap.

```sh
node --import tsx scripts/generate-npm-compat-report.mjs --perf-only \
  --only "$pkg" --lane standalone-dynamic --lane-budget-ms 120000 \
  --partial-output ".tmp/check/$tag.json" --inspect-binary ".tmp/check/$tag.wasm" --no-write
```

All six builds agreed with Node on all three dynamic inputs. The budget
selected O1 for Chalk on both sides. The other packages used O4.
Compilation times below are single observations on a shared machine.

| Package | Base / patch SHA-256 prefix | Bytes | Prepared compile ms | Binaryen ms |
| --- | --- | ---: | ---: | ---: |
| strip-ansi 8.0.0 | a1a88e4b018d / 669cd31f23f4 | 76172 / 76284 | 1256 / 884 | 853 / 727 |
| string-width 9.0.0 | 1a1d4295600b / 0c448ae3011b | 583077 / 583252 | 4782 / 4755 | 3403 / 3455 |
| chalk 6.0.1 | ae3e9e28fe42 / cf352cea6181 | 1218148 / 1218323 | 48036 / 46954 | 3241 / 2023 |

Each of four processes alternated two instances per binary and the native
operation in balanced order, reversing the initial order in half the
processes. Each instance passed 84 short checks against Node before timing.
After 120 warmup rounds each process measured 100 rounds at seed 4381 with
7,700 operations for strip-ansi and 770 for each other package. Every
batch matched Node. The time columns are individual medians. Time saved
is the median of ten-round blocks of paired comparisons, averaging the
duplicates within a round, with 95% bootstrap intervals within processes.

| Package | Base µs/op | Patch µs/op | Node µs/op | Paired time saved |
| --- | ---: | ---: | ---: | ---: |
| strip-ansi | 0.1580 | 0.1536 | 0.0346 | 3.04% [1.29, 3.98] |
| string-width | 2.8182 | 2.8233 | 0.3895 | −0.17% [−1.98, 4.46] |
| chalk | 2.3198 | 2.3496 | 0.2102 | 0.27% [−0.23, 0.96] |

A second strip-ansi comparison used six fresh processes with 150 measured
rounds of 16,500 operations each. The observed saving was 1.91%
[1.15, 2.55] wall time and 2.11% [1.20, 2.61] thread CPU. Five processes
favored the patch. The patched driver runs at about 0.22 times Node speed.
Neither other package shows a clear speed change. All binaries grew
slightly.

Cold medians in ms from six fresh processes per variant. Each cell gives
base / patch / Node. Module includes Node import for the native run.
Harness includes process startup, setup, file read and exit. The first
batch has 11 operations. Explicit module initialization rounded to zero.

| Package | Module | Instance | First batch | Harness |
| --- | ---: | ---: | ---: | ---: |
| strip-ansi | 0.54 / 0.48 / 1.18 | 0.50 / 0.57 / 0 | 0.60 / 0.70 / 0.14 | 44.47 / 43.67 / 45.19 |
| string-width | 1.60 / 1.29 / 24.99 | 3.32 / 1.89 / 0 | 13.61 / 13.21 / 12.81 | 121.80 / 111.11 / 49.27 |
| chalk | 2.72 / 3.08 / 5.20 | 4.02 / 3.76 / 0 | 7.78 / 4.44 / 0.15 | 56.44 / 50.73 / 45.00 |

The final strip-ansi rebuild reproduced 669cd31f23f4 byte for byte.
All 47 tests in issues 9133, 9426 and 10398 passed with one Vitest
worker, including wrong-answer traps on both backends. TS7, Biome,
Prettier, compiler boundary inventory and size gates passed. Local testing
covered the focused suites. The test262 edition gate runs separately.

Independent review found a repeated definition lookup that can walk the
entire function for every search when Prepared validation is enabled.
The pass now reads the definitions lazily once per function. All 47 focused
tests passed again. The reviewer found no semantic or layering blocker.
