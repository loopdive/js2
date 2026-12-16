---
id: 8017
title: "Share compact receiver checks across consecutive literal field reads"
status: done
completed: 2026-12-16
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7983, 8015]
assignee: "ttraenkler/codex"
---

# Share compact receiver checks across consecutive literal field reads

## Evidence

On 16 December 2026 the full standalone Prepared compiler with [checked key hashes](https://github.com/loopdive/js2/pull/8097) produced O4 digest `4cfd946b747ebd8b920f4913b732f1c6e9f66006833e79360dd481aef7456203`. In a full warm Acorn self-parse, 52,014 of 52,150 overlapping adjacent read pairs found both keys on live compact records. A diagnostic rewrite of four groups with profiled positions guarded 94,877 reads across 42,864 visits. The whole-parse paired time change was −1.18% and −1.36% in two orders, six process groups each. Those are diagnostic results, not a forecast for the regular compiler.

One group with 32,550 visits was already consecutive before O4. The constructor selection pass already sees both literal keys in insertion order. Use this evidence as a prediction only. No training run or application-specific knowledge should be required.

## Implementation Plan

1. In `src/backend/wasmgc/program/compact-record-sites.ts` retain the ordered distinct literal keys of small constructors already selected for the compact representation. Feed predictions into `src/backend/wasmgc/program/compact-records.ts`. Predicted positions must never authorize a read.
2. Share the existing live record checks from `src/backend/wasmgc/program/compact-record-access.ts`. In `src/backend/wasmgc/program/compact-record-reads.ts` recognize adjacent fused literal reads with an unchanged receiver. Before any assignment check representation, materialization, flags, realm and every exact key in the predicted position. Load the live values directly on success. On any failure run the entire original sequence once in order, preserving diagnostics. End a group on any other instruction or receiver reassignment.
3. Exercise hits, changed layouts, getter effects and ordered exceptions in `tests/issue-7983-compact-records.test.ts`. Verify the regular standalone build, full AST and API, token and mutation comparisons, scoped test262 verdicts and byte-identical JS environment. Compare raw and optimized bytes, native code and full warm time to a duplicate control, historical direct Wasm and native V8. Check the composition against the predecessor and keep phase times separate.

## Implementation and evidence

Implementation `e37cb113d42db` uses the existing constructor selection to supply its ordered set of immutable literal keys. The closed standalone projection uses this order as a hint for bounded, straight-line groups of fused reads on the same local. Only a live compact record with clear flags, no materialized table, an initialized realm and all exact key identities can bypass the getter. A write to the receiver local ends the group. An accessor, a changed key or any other miss runs the original instructions in order. The new path uses one scratch local per selected function and no new cache, object fields, imports or training inputs.

Three warm self-parses on each counted O4 artifact agreed. The shared getter ran 1,194,023 → 1,128,923 times. The 65,100 avoided calls became direct field reads in 32,550 groups in `checkExpressionErrors`. The function ran 34,722 times, so not every invocation reached the group. The other three emitted groups were cold on this input. The counts for own lookup (472,470), parent lookup (173,108) and layout binding (28,238) were unchanged.

### Comparison with native V8

V8's `AccessInfoFactory::ComputeDataFieldAccessInfo` obtains a field position and representation from a map. `PropertyAccessBuilder::BuildLoadDataField` emits the load. `LoadElimination::ReduceCheckMaps` removes a map check when the effect state already proves it. In the ARM64 capture of the same JavaScript function, one map comparison guarded both loads and their signed integer tests. The Wasm fast arm checks the live representation and two key identities, then loads both values directly. Its slow arm still contains the original calls.

| TurboFan instruction region | Bytes | Instructions | Loads | Stores | Direct calls | Indirect calls | Conditional branches |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Native JS | 1,268 | 309 | 75 | 30 | 13 | 9 | 36 |
| Prepared before | 2,980 | 745 | 227 | 13 | 36 | 0 | 114 |
| Prepared after | 3,132 | 783 | 245 | 14 | 36 | 0 | 121 |

These are static counts, including the fallback. The dynamic counts above come from separate instrumented modules. Timings use the unmodified binaries.

### Four-way comparison

Acorn 8.16.0 parsed its unchanged 230,975-byte source as an ES2025 module on Node 25.9.0 ARM64. The baseline without either change was `32824118aab25`. The two independent control processes ran identical main code at `58c47e390044b` (checked hashes). The same grouping patch was applied to both source trees, including a separate build without hash reuse. All four source and fixture snapshots were checked against Git and the patch. The standalone Prepared compiler and Binaryen O4 (except unsupported flatten for try_table) ran once per build under variable load. These compile times should not be used to compare compiler throughput.

Each of two runs used six process groups, with the variant order reversed for the second run. Each process warmed up 20 times and ran 15 interleaved blocks of two full parses. Every parse returned 422 top-level statements. The table gives medians across the 12 groups. CPU is warm thread time. The historical direct artifact was reused. V8 load includes module import.

| Build | Compiler s | O4 s | Process and harness ms | Read and hash ms | Load ms | Init ms | First parse ms | Warm ms | CPU ms | Speed / V8 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Before both | 53.17 | 47.61 | 31.338 | 5.521 | 9.466 | 20.704 | 126.061 | 31.998 | 32.005 | 0.123 |
| Groups alone | 43.04 | 32.90 | 31.314 | 5.291 | 9.500 | 20.683 | 126.891 | 31.906 | 31.912 | 0.123 |
| Hashes alone | 32.98 | 33.85 | 31.514 | 1.560 | 9.587 | 20.838 | 124.136 | 31.852 | 31.858 | 0.123 |
| Combined | 55.25 | 49.70 | 31.859 | 5.201 | 9.542 | 20.980 | 125.186 | 31.796 | 31.792 | 0.124 |
| Identical hashes | — | — | 31.236 | 1.502 | 9.796 | 20.948 | 125.328 | 32.017 | 32.025 | 0.123 |
| Direct Wasm | — | — | 31.061 | 6.947 | 6.845 | 23.089 | 258.242 | 69.767 | 69.638 | 0.056 |
| Native V8 | — | — | 31.535 | 1.458 | 2.149 | 0.053 | 16.526 | 3.928 | 3.925 | 1.000 |

Paired wall time versus the mean of the identical main processes changed by -0.87% and -0.26% in the two runs, pooled -0.66%. 8 of 12 group medians were lower. The duplicate-control differences ranged from -1.32% to +1.53%. Grouping alone gave -0.52%, hash reuse alone -0.16%, and both changes versus neither -0.34%. The multiplicative interaction was +0.29%. These are block ratios aggregated within each process group and then across groups. No group was discarded.

The raw module grew from 3,004,765 to 3,005,239 bytes and O4 grew from 2,974,592 to 2,975,000 bytes. Across two separate heap processes, allocated bytes per parse changed from 11,418,866 to 11,418,861 and retained bytes per AST from 6,745,855 to 6,745,856. The main and combined O4 digests were `4cfd946b747ebd8b920f4913b732f1c6e9f66006833e79360dd481aef7456203` and `e65029a6547d60ced64825b1ef2636f1fb05766f50fde342b2ef031a84061aaa`.

The two orders gave −1.63% and +0.13% for the combination versus neither. The small timing difference overlaps control variation. This run does not establish a timing interaction. The load reduction is reproducible. Heap use is effectively unchanged. A useful next step is to represent several field positions by a single proven shape identity and reuse it across unmodified receiver copies. A live shape check must still fail after materialization or a different layout. Accessor calls and any possible mutation end reuse.

### Verification

- All four full Prepared standalone builds matched 23/23 ASTs and 2/2 API cases before and after O4. No imports or abort bodies. The combined tokenizer and parser token streams matched all 41,890 entries and detected four deliberate mismatches each, raw and optimized.
- Six local suites passed 23/23. The compiled fixture took four direct loads over two matching calls and checked a different key in the second slot, edits to live fields, receiver reassignment, a mutating first getter and exceptions at either position against native execution. The reassignment fixture uses separate receiver snapshots.
- The scoped constructor selection preserved all 755 official test262 verdicts (520 passes including 36 without a body, 148 failures, 87 compile errors) and all six staging verdicts (four failures, two compile errors). No differences in errors, reachability, path verification or verified binary length. These cases check compatibility. The generated fixture and Acorn counters establish activation. Fifteen JS-environment binaries matched byte-for-byte, with 11 unchanged refusals.
