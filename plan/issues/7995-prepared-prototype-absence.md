---
id: 7995
title: "Reuse live absence proofs for compact WasmGC record prototypes"
status: done
completed: 2026-12-15
created: 2026-12-15
updated: 2026-12-15
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7981, 7983, 7984]
assignee: "ttraenkler/codex"
---

# Live absence proofs for compact record prototypes

On 2026-12-15, main `70afbe44be7d` has the same compiler, tests and scripts as the selected compact build from [PR 8058](https://github.com/loopdive/js2/pull/8058). The pinned raw Acorn 8.16.0 module has SHA-256 `23a6bfe01ae53d71e7a2deb43a5264244e492d03ecb58bd9de56a081e5fca5c9`. Re-emitting it from the captured module reproduced those bytes before instrumenting a cold and a warm self-parse. The warm parse executed 75,859 prototype walks and 151,718 nested ordinary own-name searches. An observer evaluated the existing bounded absence proof before each full lookup. The first slot was empty 126,503 times. The probe passed one different hash 21,091 times and two 4,124 times. All 23 ASTs and both API cases still matched. These are execution counts, not a time estimate.

## Implementation Plan

1. Reuse the live table inside `guardRecordPrototypes` in `src/runtime/wasmgc/values/fresh-ordinary-record-body.ts` for the authenticated single-key path in `src/backend/wasmgc/program/compact-record-access.ts`. Preserve the exact ordinary search on that parent when evidence runs out. Compare the first-slot test with the existing `proveHashedOwnAbsence` from `hashed-own-absence.ts`. Keep the ordinary path for other callers.
2. Keep the current receiver, flags, string-wrapper, table, chain-depth and explicit null-termination checks. No value or negative lookup is cached across mutation. No source-specific keys or thresholds. Keep reentrant setters, getters and strict errors observable in program order.
3. Extend the real compiled fixtures in `tests/issue-7983-compact-records.test.ts` to cover live inherited data and accessors behind hash collisions, deletion, reinsertion and reentry. Include a positive check that the new branch executes and that an uncertain case takes ordinary lookup.
4. Compare the same unchanged parser and driver, two reference lanes, the historical direct module and native V8. Verify generated Wasm imports, ASTs, token streams, APIs, mutation behavior, targeted test262 files, JS host output, module bytes and phased timings. Measure the combined effect with the [shared read consumer](https://github.com/loopdive/js2/pull/8060) when available. Choose the simplest useful implementation without assuming removed calls translate to a speed improvement.

### Additional measured consumer

A separate counter on the same verified module attributed 194,808 missing parent lookups to three-field initialization and 72,520 to five-field initialization. These are disjoint from the single-key checks. Apply the same first-slot proof to these two compact paths as a third variant. Both already check every key for a nonzero hash. Inspect all parents and keys before the first store, and keep the generic unprojected initializer unchanged.

## Implementation Summary

The selected implementation checks the first slot of the current parent table for every prehashed literal. It reuses the map already checked by the common walk. A null slot proves absence. A collision, a tombstone or a matching entry runs the original full lookup on the same parent. The grouped initializer checks every key before writing. There is no state to retire, no new object storage, and no caching across calls. Other callers still use the ordinary walk.

### Two consumers of one proof

On 2026-12-15, the compiler from `70afbe44be7d` produced the same compact baseline as above. Two reordered comparisons used six alternating groups each, 20 warm-ups, 15 blocks of two warm parses per lane, and a second process using the identical reference artifact. Within each block the reference is the mean of the two reference medians. The paired changes are medians of the group median ratios. Standalone wall times below are medians of process medians in milliseconds. They answer a different question from the paired ratios.

| Path | Warm A | Warm B | Paired change A / B | O4 bytes |
| --- | ---: | ---: | ---: | ---: |
| Compact baseline | 40.732 | 40.367 | reference | 2,939,242 |
| Identical control | 40.670 | 40.625 | −0.79% / +0.91% | 2,939,242 |
| First bucket, single key | 40.138 | 40.043 | −0.64% / −1.25% | 2,939,272 |
| Bounded probe, single key | 39.937 | 39.872 | −1.60% / −1.48% | 2,939,352 |
| First bucket, single and grouped | 39.459 | 39.372 | −2.53% / −2.93% | 2,939,484 |
| Historical direct | 69.742 | 69.852 | | 2,925,509 |
| Native V8 | 3.981 | 3.922 | | |

One single-key result falls inside control variation. Reusing the same first-bucket proof across both consumers improved the full parse in all twelve groups. The bounded loop was unnecessary. The recorded compiler and O4 times in seconds were 34.14 and 37.09 for the baseline, 31.23 and 31.64 for single, 31.42 and 31.02 for bounded, and 31.83 and 30.58 for grouped. These are individual builds.

### Composition with the shared read consumer

After [PR 8060](https://github.com/loopdive/js2/pull/8060) merged, the same comparison used all four combinations, with main `9eaea0239fd5` as the duplicated reference. The merged candidate `6ccdb38f118c` emitted SHA-256 `8457fa4295e34e27791942885f108ffc85b05f1880fd99740fbd77a5a4c66596` raw, `ac41192811c4489aba8e587e3b8258a7a5b9ca801ff7c480ad7f16cf1619c7bb` optimized. Measured on unchanged Acorn 8.16.0, module source 230,975 bytes (`efb0124a960b`), driver `f2e0fb53c72a`, ECMAScript 2025, Node 25.9.0. All candidate binaries used Binaryen O4 without the unsupported try_table flatten pass. The historical direct artifact was reused. No new direct compiler time was measured.

| Build | O4 bytes | Harness | Module load or compile | Init | Cold parse | Warm A | Warm B |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Neither change | 2,939,242 | 31.761 | 9.482 | 20.843 | 127.037 | 40.818 | 40.419 |
| Shared read (main) | 2,945,289 | 31.114 | 9.483 | 20.938 | 128.715 | 39.917 | 39.970 |
| Identical main | 2,945,289 | 31.536 | 9.620 | 21.653 | 131.001 | 39.907 | 39.814 |
| First bucket only | 2,939,484 | 31.404 | 9.515 | 21.197 | 126.674 | 39.714 | 39.682 |
| Both | 2,945,531 | 31.820 | 9.446 | 21.807 | 133.439 | 39.152 | 39.385 |
| Historical direct | 2,925,509 | 31.815 | 6.926 | 24.751 | 265.353 | 69.890 | 70.283 |
| Native V8 | | 31.481 | 2.202 | 0.056 | 16.589 | 3.927 | 4.182 |

Harness through cold values are from A, all times in ms. Compiler and O4 times for the reference were 35.70 and 37.67 seconds, and for both 30.85 and 33.77 seconds. Relative to duplicated main, the added proof lowered paired warm wall by 2.70% and 2.19% (thread CPU 2.93% and 2.16%). Control differences were −0.26% and +0.03%. Relative to neither change, the direct within-block comparison of both saved 3.79% and 2.93%, faster in 12 of 12 groups. This measures the composition without summing percentages. The observed warm rate remains about 0.10× V8. The proof adds 242 optimized bytes.

### Verification

All four standalone combinations passed both the raw and O4 corpus with 23 exact ASTs and both public API cases, no imports and no raw abort bodies. The independent token driver on the selected proof with and without the shared read consumer matched 41,890 entries in each of the tokenizer and parser streams in raw and optimized form. Each stream rejected four deliberate mutations. Compiled fixtures exercise positive bypass, collisions, live inherited accessors, reentry, deletion and reinsertion.

Against both corresponding bases, 15 targeted standalone test262 files across five editions retained 13 passes and two prior compilation errors (Reflect.ownKeys and Set.prototype.union). All 18 emitted artifact hashes matched in each comparison. This sample did not exercise the compact record transformation. The positive controls are the compiled fixtures and the full parser. Six ordinary host products and two admitted Prepared host products were byte-identical and four Prepared refusals unchanged. Full-edition conformance remains a separate check.
