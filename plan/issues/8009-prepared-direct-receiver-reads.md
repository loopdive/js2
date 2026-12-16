---
id: 8009
title: "Preserve Prepared receiver layouts when type inference removes the base guard"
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
related: [7981, 7987, 7991, 7996, 7997, 8007]
assignee: "ttraenkler/codex"
---

# Preserve Prepared receiver layouts for direct Get

## Evidence

On 15 December 2026 the full standalone Prepared self-parse of Acorn 8.16.0 on main `97d685730306` produced optimized module SHA-256 `20f418a26180e0a31d72e5d405ac384b5e6eeb6afda90b64c9d71c83228e1c3c`. A census of these bytes counted 28,238 receiver binding calls including 18,583 getter calls. The current matcher requires a diagnostic index from the guard fusion. A direct `js.object.get(base, key, base)` has no such index. Removing an unnecessary carrier test can therefore also lose the receiver layout. [Session C's legalization plan](https://github.com/loopdive/js2/pull/7526#issuecomment-7748219766) is waiting for this boundary.

## Implementation Plan

1. In `src/compiler/ir-program-presentation.ts` and `src/backend/wasmgc/program/fused-property-read.ts`, separate authenticated Get and layout support from optional normalizer and guard support. Preserve the existing fusion, training and compact storage contracts. The direct-only path must work without diagnostic messages. Never substitute the Get slot for the fused helper.
2. In `src/backend/wasmgc/program/receiver-layout.ts` recognize the exact Get target, same single-assignment receiver local in both positions and a certified immutable string key. Count both forms in one method scan. Preserve key budgets, writer checks, structural privacy and descriptor retirement. In `receiver-layout-bodies.ts` reuse the existing binding, hit and miss code. On a direct miss pass the original base, key and receiver to ordinary Get. Keep a real diagnostic index only for fused calls.
3. Quality criterion: one descriptor protocol, one collection pass, no extra per-object storage, no broadening by source spelling, no extra guard on a data hit and no new helper in a fused-only module. Reject mismatched receivers and preserve startup, lazy object, inherited accessor, replacement and re-entry behavior.
4. In `tests/issue-7981-prepared-receiver-layout.test.ts` cover direct-only and mixed reads, exercised hits and fallback, and a distinct third argument. Compare against the JavaScript oracle. Check the real full standalone path before and after O4, public API, ASTs, tokens, mutations, JS-host bytes and affected test262 verdicts. Carry V8 and direct Wasm in timing comparisons. Separate prospective coverage from measured speed.

## Results on 15 December 2026

A proved ordinary receiver no longer needs a diagnostic-bearing Get to retain its layout. Both forms share the same method scan, key budget, live descriptor, invalidation and getter handling. Matching requires the exact native target and the same single-assignment receiver local in both argument positions. A miss forwards the original third operand to the correct continuation. A mixed module adds the second binder only when a direct read survives selection. No extra storage is attached to each receiver. The compiler does not infer a data property, a stable prototype or a constant result from the receiver type.

### Composition experiment

The experiment asks what happens if an earlier pass gives the backend a direct Get. Start with main `97d685730306` and a second copy with the four backend and presentation files changed. In both copies, immediately after lifting the invocation context and before read fusion, replace the same ordinary-carrier tests and normalizers at single-assignment method reads with the following diagnostic form. Use the actual original guard on the evaluated base and trap on failure. Reload the base and immutable string key and call the authenticated Get with the same receiver as its third argument. This is a measurement fixture. No trap, inferred fact, method name or profile from this experiment enters the product. A negative control inverted one active check in each arm and trapped in the expected function.

Both compilers selected the same 1,965 experimental sites. Of these, 845 executed during the self-parse. Counter copies of the raw modules observed exactly the same 1,958,470 visits, including identical counts at every individual site, in three warm repetitions. The previous matcher sent every visit to general Get. With this change, 1,930,232 visits (98.56%) loaded a data value directly and 28,238 entered the binder. This also preserves dependent helper and module-field specializations that otherwise fell below the layout threshold. The paired benefit measures the whole combination. Three other direct sites already existed independent of the experiment.

On the ordinary build from main `6193302168d2`, exactly those three existing sites newly match. They are `prototype` loads in the three static API entry points. The emitted code takes that edge for a closure, which cannot also have the ordinary receiver subtype. The self-parse visits only one of the three sites, enters the binder once and falls back. No additional data hit occurs in this run. The existing diagnostic reads already had layouts. The ordinary comparison therefore measures a much smaller change. Do not extrapolate the number of provable ordinary bases from the forced experiment.

### Complete self-parse

Use unmodified Acorn 8.16.0 as an ECMAScript 2025 module, source SHA-256 `efb0124a960b34d53f9928c4926bfcfd300bb6a3d7ab64ee949b3a8bed1c7e5f`. Run `tests/dogfood/acorn-prepared-standalone-corpus.mjs` and `tests/dogfood/acorn-prepared-paired.mjs` with Node 25.9.0, arm64, V8 14.1.146.11-node.25. Use lockfile Binaryen O4 with names preserved and the unsupported flatten pass omitted for try_table. Compare each pair with a duplicate control, historical direct Wasm and native V8. Six rotated groups use both orders, a fresh process per arm, 20 warm-ups, then 15 paired blocks of two full parses. Each returns 422 top-level statements. Report the median of each process and then across groups. Source compilation and optimization are single observations in seconds under different machine loads. Rows reusing artifacts have no new compilation time. Other times are milliseconds. The warm parse excludes startup.

| Run | Source s | O4 s | Harness | Module | Init | Cold | Warm wall | Warm thread CPU | O4 bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Experimental control | 30.308 | 30.288 | 32.332 | 9.723 | 20.958 | 119.428 | 38.457 | 38.454 | 2,920,195 |
| Experimental control copy | — | — | 32.277 | 9.748 | 21.094 | 122.144 | 38.292 | 38.298 | 2,920,195 |
| Experimental with shared layouts | 29.627 | 32.247 | 31.501 | 9.802 | 21.282 | 124.792 | 33.413 | 33.421 | 2,986,367 |
| Direct Wasm in experiment | — | — | 31.362 | 7.155 | 23.877 | 262.506 | 70.396 | 70.195 | 2,925,509 |
| Native V8 in experiment | — | — | 31.509 | 2.298 | 0.056 | 16.681 | 3.952 | 3.950 | — |
| Regular main | 49.687 | 47.322 | 31.948 | 9.746 | 21.301 | 121.610 | 32.306 | 32.312 | 2,974,925 |
| Regular main copy | — | — | 31.424 | 9.823 | 21.320 | 126.852 | 32.156 | 32.152 | 2,974,925 |
| Regular with shared layouts | 30.346 | 31.940 | 31.794 | 9.821 | 21.299 | 123.629 | 32.416 | 32.422 | 2,975,291 |
| Direct Wasm in regular run | — | — | 31.263 | 6.986 | 23.558 | 255.075 | 69.970 | 69.600 | 2,925,509 |
| Native V8 in regular run | — | — | 31.472 | 2.223 | 0.055 | 16.634 | 4.133 | 4.090 | — |

For the paired delta, divide each two-sample block median by the mean of the two control block medians, then take medians per group and across groups. In the experiment the warm wall reduction was 12.84% (12.43% to 13.47% across six groups), with 12.81% less thread CPU. The duplicate differed by −0.03%. The experimental module grew by 66,172 bytes. On regular main the paired changes of −0.11% wall and −0.10% CPU were within noise. The duplicate differed by −0.46% wall. The regular module grew by 366 bytes. The candidate runs at 0.127× V8 throughput.

In separate heap runs, regular main and the candidate allocated about 11.42 MB per parse and retained 6.75 MB per saved tree (6,745,872 vs 6,745,869 bytes). V8 retained 3.73 MB. Both experimental arms also retained 6.75 MB. Three rotated fresh processes per build used forced collections outside the timed comparison. Retained tree size does not measure peak process memory.

O4 SHA-256 in control and candidate order

- Experimental `33f2fb39f2fe88d4700987b7df144b73c5a78dd6f2f72c24c8cc92f0628f35aa` and `049d9ebe96cb79a6476a105500bd20fb82c38787d712f16a841b75a2f37cb229`
- Regular `17ad0e569c27249603f21ec095985eddc792bd37ddcca4e97a534f115efa41a0` and `2fcd83ef33429be00d3a1ec085e4a162f604ce2c7ca08ace34ce8a6b66fc00a1`
- Historical direct `61ca065345a7a430b250c7063adacb1753e89cac64d3dee0818d2c4a449a4ec9`

### Machine code and next constraint

[V8's map check](https://github.com/nodejs/node/blob/v25.9.0/deps/v8/src/compiler/property-access-builder.cc#L108-L139) can rely on a stable-map dependency. Its [data-field load](https://github.com/nodejs/node/blob/v25.9.0/deps/v8/src/compiler/property-access-builder.cc#L351-L390) uses a known offset and can propagate a stable field map. In this compiler, a reliable receiver is only the first premise. Loading a live descriptor and checking its current value keeps writes, deletion and accessor changes observable.

The arm64 TurboFan dump for `nextToken` (Wasm function 364, `__closure_318`) shows why code size and total time must be measured independently. These are static instruction-region sizes and decoded sites, including cold paths. They are not event counts. The V8 row uses the last of two optimized versions in the same Node release and includes six inlined functions, among them `readToken` and `skipSpace`.

| Form | Bytes | Instructions | Loads | Stores | Conditional branches |
| --- | ---: | ---: | ---: | ---: | ---: |
| Experimental control | 7,400 | 1,764 | 619 | 77 | 269 |
| Experimental with shared layouts | 8,904 | 2,140 | 753 | 79 | 335 |
| Regular with shared layouts | 12,040 | 2,924 | 1,000 | 129 | 441 |
| Native V8 | 4,056 | 907 | 284 | 33 | 129 |

The experimental fast path costs extra instructions but skips general lookups. Across the whole instrumented raw module, ordinary find-own calls fell from 1,511,971 to 833,448. Do not add these nested calls to the site totals. A separate counter on the regular candidate before and after O4 found 503,272 entries into the general number unboxer per parse. Of those, 496,263 were i31 and 7,009 boxed numbers. These observed types cannot replace a proof or a continuation for other inputs.

### Checks

- All 26 tests in ten focused files passed. A production fixture exercises registration without a normalizer. A separate pre-fusion fixture executes direct-only, registered but unused guards and mixed modules. It checks hits, misses, deletion, shadowing, getter replacement and re-entry, and a distinct accessor receiver.
- Both experimental builds and both regular builds match all 23 ASTs and both public APIs before and after O4, without imports or abort bodies. On the regular candidate, both token streams matched all 41,890 tokens through EOF by label, range and value. Each rejected four deliberate mutations, both raw and optimized.
- All 125 test262 outcomes and failure signatures match main across ES3, ES5, ES2015, ES2022 and ES2025. Of 113 passes, 107 ran through standalone IR and six were expected parse-time SyntaxErrors. Seven compile errors and five execution failures remain on each side. This targeted sample leaves full coverage to the merge queue.
- Six ordinary host binaries and two Prepared host binaries match byte for byte. Four refusals match. No host paths or language-level proofs were changed.
