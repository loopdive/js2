---
id: 10387
title: "Keep constructor objects in wide records across symbol property writes"
status: done
completed: 2026-12-28
sprint: current
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: compiler
goal: npm-library-support
related: [9448, 9496, 9525, 9685, 10353]
assignee: "ttraenkler/codex"
---

# Keep constructor objects in wide records across symbol property writes

## Problem

The 2026-12-28 npm comparison at e86bbc4193 on Node 25.9.0 measured 2.322 µs per warm Commander 15.1.0 operation versus 0.061 µs in Node. The comparison constructs a real command and sets and reads its name. All three answers match.

In a separate named build the ordinary Set body took 53.73% of 4,755 CPU samples. Every constructor started a wide record, appended two keys, then materialized the ordinary table in EventEmitter.init at the first symbol assignment. There were 42 ordinary Set calls and three table growths per instance. The old representation required every key to be a hashed string.

## Implementation Plan

- Expose the native symbol type and existing ordinary property hash through NativeReceiverSlots. In wideAccess admit symbols as well as hashed strings. Keep the string-only path for literal reads and writes.
- In wideTypes, wideStep, wideSlot and hashKeys keep the actual key and its canonical hash on the shared shape. Reuse the value array type for row keys. Require identity on hits, falling back on ambiguous hashes. Preserve the existing checks for writable descriptors, receiver and prototype effects.
- Exercise distinct symbols with equal descriptions, aliases, key order, getters, inherited setters, non-writable fields and conversion to an ordinary table. Compare with Node and ensure the optimization is exercised.
- Measure the same standalone dynamic npm workload with separate startup and warm timings. Repeat the helper counts, compare sizes and run the neighboring record tests. Check interaction with #10144 and #9986. No package-specific lowering or benchmark changes. Reuse the ordinary key hash and one row-array type. Keep a single append path for both key kinds.

## Acceptance

The real operation must match Node on every input, avoid repeated early materialization and show a reproducible warm gain. Existing string accesses and ordinary fallback semantics must remain valid.

## Second experiment

The first build measured 1.231 µs warm and matched Node on all three inputs. Instrumentation found 46 wide appends per construction and no table materialization, yet all 46 appends searched the prototype chain again. The existing shape witness covers two levels. In wideAppends and provenAbsent, try also remembering a third prototype after the ordinary search proves the key absent. Recheck all links, key sequence counters and chain termination before writing. Leave grouped fills and array proofs bounded to two levels. Test mutations on the third prototype and check the separately built symbol-only version.

## Results on 2026-12-28

The shape now stores the actual key, its canonical hash, and an optional third prototype with its insertion count. Each object still has the same fields. The key array and value array are separate instances of one array type. Literal accesses remain string-only. Equal hashes without object identity go to ordinary property lookup. A writable inherited entry allows that one assignment without recording an absence.

The diagnostic builds with debug names ran the same 11 operations (seed 4381, checksum 46) with per-function entry counters. The ordinary Set row counts calls to its ordinary body, excluding the wrapper which now handles symbols.

| Count | e86bbc4193 | Symbols | Symbols and third prototype |
| --- | ---: | ---: | ---: |
| Wide records created | 11 | 11 | 11 |
| Appends | 22 | 506 | 506 |
| Materializations | 11 | 0 | 0 |
| Ordinary Set body | 462 | 0 | 0 |
| Ordinary table growths | 33 | 0 | 0 |
| Full parent absence checks | 22 | 506 | 44 |

The uninstrumented comparison used the unchanged standalone dynamic npm fixture on Node 25.9.0. All variants passed all three calls (6, 4, 3) and 84 extra checks over seven seeds and twelve batch sizes. The report requested O4 and applied O1 within its 120 s budget. An initial run of the combined change under contention only reached O0. Its results are excluded from the like-for-like comparison.

| Build | Warm µs per operation | Thread CPU µs | Raw bytes | O1 bytes |
| --- | ---: | ---: | ---: | ---: |
| e86bbc4193 | 4.919 | 3.475 | 4,381,891 | 3,888,713 |
| Symbols | 2.510 | 1.873 | 4,393,781 | 3,900,509 |
| Both | 1.669 | 1.255 | 4,394,259 | 3,900,977 |
| Native Node | 0.107 | 0.098 | — | — |

Four processes alternated order. Each discarded 144 rounds then measured 96 rotated and reversed rounds of 2,178 operations (checksum 9,438), with duplicate instances of the baseline and combined builds. The table shows medians after averaging duplicates within each round. The paired wall-time reduction was 64.8% (365/384 rounds faster), the CPU reduction 63.2% (384/384). The third-level check saved another 33.4% of wall time relative to symbols alone. The combined build was still about 15× slower than native Node. Binary size rose by 12,264 bytes (0.32%). Absolute timings varied under system load.

On a separate two-level string-only constructor control, both versions appended 100 keys over 20 objects. Over 200 interleaved rounds of 5,000 objects, medians were 43.76 and 43.87 ns. The candidate won 99 rounds. There is no clear change on this control.

### Startup and build costs

The matched O1 builds took 25.62 / 25.61 / 52.59 s in Prepared code generation and 2.84 / 2.81 / 5.49 s in optimization (baseline, symbols, both). Native Node time in the final unpaired report was also twice as high under concurrent load. Separate named builds took 26.97 / 26.99 / 27.02 s in Prepared code generation. These samples do not establish a compiler-time change.

Fresh process medians, six per variant, rotating all six orders, in ms. Node imports the package. Standalone modules have no imports and no separate module-init export, so instantiation includes startup.

| Build | Harness setup | Read bytes | Compile or import | Instantiate | Cold 11 operations | Process and remainder |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| e86bbc4193 | 5.52 | 0.86 | 11.99 | 14.03 | 5.58 | 43.68 |
| Both | 6.58 | 0.93 | 12.42 | 18.45 | 5.13 | 58.01 |
| Native Node | 5.21 | — | 7.92 | — | 0.16 | 47.15 |

Reproduce the fixture on each revision with an existing pinned package install and a distinct output directory. The warm comparison used O1 artifacts with SHA-256 prefixes `66c56078048c`, `a42184edabbf` and `dc1d51cc6c22`, respectively.

```sh
BINARYEN_CORES=1 node --max-old-space-size=8200 --import tsx scripts/generate-npm-compat-report.mjs \
  --perf-only --only commander --lane standalone-dynamic --lane-budget-ms 120000 --no-write \
  --partial-output .tmp/check/commander.json --inspect-binary .tmp/check/commander.wasm
```

## Validation

- 63 tests passed in the seven suites for #9448, #9496, #9525, #9597, #9683, #9685 and #10387. The four new tests exercise the emitted code with counters, two distinct symbols with the same description, a registry alias, own-key order, dictionary growth, deletion, read-only properties, getters, inherited setters and prototype chain changes.
- In an isolated copy, [PR #10144](https://github.com/loopdive/js2/pull/10144) applied cleanly. The final change of [draft #9986](https://github.com/loopdive/js2/pull/9986) at fcbbb97e68 needed manual reconciliation with the packed imports and #10144's literal read and table lookup. All 16 tests across #10204, #10353 and #10387 passed together. This checks the isolated changes, excluding the draft's unrelated older stack.
- TypeScript 7 passed on the candidate and the combined copy. Biome lint, Prettier, duplicate issue IDs, function, file and directory budgets and diff whitespace passed on the candidate.
- The npm measurement covers the dynamic operation. Full upstream tests, all Test262 editions and O4 remain unverified here.
