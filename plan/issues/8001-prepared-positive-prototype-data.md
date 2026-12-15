---
id: 8001
title: "Reuse guarded prototype data hits on partially modelled builtins"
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
related: [7725, 7997, 8000]
assignee: "ttraenkler/codex"
---

# Distinguish a live descriptor from proof of absence

## Evidence

On 2026-12-15 the optimized Prepared module on main 73d584f1f2a73 (SHA-256 `337c1421d95095f6ac6f031517125a132a7d140baf89f10a37faec04e7078333`) still repeated 55,296 builtins lookups under the identifier checks alone. The arm64 and Wasm traces show that the immediate prototype was rejected before checking its current data entry. The existing general lookup consults the identity-only marker on a miss. It returns an exact stored descriptor first.

A separate binary experiment suppressed only that parent rejection. It eliminated 63,122 of 253,046 lookups across the whole warm parse. In six groups of the unchanged Acorn 8.16.0 self-parse the paired median was 6.86% faster on wall time and 6.88% faster on thread CPU, with an A/A difference of 0.25%. The module passed 23 AST and two API checks. Rebuild and validate at source level before relying on that result.

## Implementation Plan

1. In `src/runtime/wasmgc/values/hinted-data-get.ts` reuse the existing exact-key, live data descriptor return on the immediate parent. Keep the receiver's absence proof and unmodelled-property protection. Preserve the existing fallback for tombstones, string exotics, misses and accessors. Use the same helper for both hits. No name tests, speculative constant function or second lookup algorithm.
2. In `tests/issue-7725-hinted-own-data-get.test.ts` check observable mutation during coercion, own shadows, replacement and deletion, as well as a positive fast-path control and the existing unsupported-property abort. Preserve the original receiver and order of calls.
3. Compare a freshly compiled module with identical inputs and a duplicate control, historical direct Wasm and native V8. Check unoptimized and O4 ASTs, tokens, public APIs and scoped test262 verdicts. Verify JS-host samples byte for byte and ask a fresh reviewer to challenge correctness and duplication. Report warm parse performance and size separately.

## Implementation Summary

The receiver still needs a sound proof that it lacks the key. Once that proof succeeds, the immediate parent may now return its current data entry even if the runtime only models some properties of that builtin. Both hits use the same live-key and descriptor checks. Missing entries, accessor descriptors, tombstones and string wrappers retain the original continuation. No property value or prototype relationship is cached across a user call.

All ten focused tests passed. The new positive control failed on the previous implementation and now reaches a verified hit on the held RegExp prototype. The mutation case observes a replacement during argument conversion with the correct receiver and input, followed by deletion. A missing unsupported method still aborts at the expected prototype. Independent review found no blocking issue and prompted a stronger named-abort assertion.

### Full self-parse on 2026-12-15

The control is main 73d584f1f2a73. The only intervening change before e0c1d70e23eb9 was an npm data refresh. All four source builds used the same compiler sources apart from the two changes being compared. Acorn 8.16.0 parsed its unmodified 230,975-byte ES module as ECMAScript 2025. All 422 top-level nodes were required. Node 25.9.0 (arm64, V8 14.1.146.11-node.25) ran a separate process for each variant. Both Wasm paths have zero imports. Only the JavaScript control runs Acorn as JS. The old direct module is the pinned earlier artifact, with no new compiler timing.

Eight groups of `tests/dogfood/acorn-prepared-paired.mjs` reversed and rotated the order with 20 warmups and 15 paired blocks of two full parses per process. The table shows medians across groups. Build and Binaryen columns are single observations in seconds. Other times are milliseconds. Load is V8 Wasm compilation or JS import. Init includes instantiation and module startup. Harness is process startup. Warm timing excludes all three, file reading, hashing and validation. O4 omits Binaryen's unsupported flatten pass for try_table.

| Build | Compiler s | O4 s | Harness | Load | Init | Cold | Warm | Thread CPU | O4 bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Control | 31.39 | 35.39 | 31.88 | 9.73 | 21.27 | 138.13 | 38.96 | 38.96 | 2,959,196 |
| Duplicate | same | same | 32.21 | 9.73 | 21.14 | 132.69 | 38.81 | 38.82 | 2,959,196 |
| Shared keys | 34.59 | 33.14 | 31.87 | 9.87 | 21.43 | 135.14 | 38.64 | 38.64 | 2,993,322 |
| Prototype data hit | 31.83 | 31.45 | 32.13 | 9.69 | 21.34 | 137.04 | 36.32 | 36.33 | 2,959,160 |
| Both | 31.85 | 32.17 | 31.60 | 9.87 | 21.85 | 135.70 | 36.28 | 36.28 | 2,993,286 |
| Old direct | — | — | 32.38 | 7.22 | 24.94 | 271.32 | 70.40 | 70.25 | 2,925,509 |
| Native JS | — | — | 32.41 | 2.26 | 0.06 | 17.06 | 4.26 | 4.20 | — |

Relative to the mean of the two controls within each block, median warm time fell 1.14% with shared keys, 6.81% with the data hit and 6.75% together. Both the data hit alone and the combination won in all eight groups. Shared keys on top of the data hit changed time by −0.45% with mixed signs, inside the duplicate-control variation (−0.68% median). There is no established extra speedup from adding the layouts. The combined build reaches 0.117× native V8 throughput.

O4 SHA-256 prefixes in table order are `337c1421d950` (twice), `5d5b3a63c42c`, `04cc9917b124`, `1b3bc4dc8396` and `61ca065345a7`. The Acorn source prefix is `efb0124a960b`.

### Correctness

All four raw and optimized standalone builds passed 23/23 exact AST cases and both public API checks without imports or emitted abort bodies. A separate token driver for the combined build checked 41,890 tokens from each of the tokenizer and parser including EOF. Both streams matched on raw and O4 and rejected four deliberate mutations per stream.

The scoped standalone test262 set covered 60 files across ES3, ES5, ES2015, ES2022 and ES2025. All four variants matched each file's verdict, error signature and Prepared attribution. The 54 passes had confirmed Prepared execution. Four existing compile failures and two existing execution failures remained. This set exercises prototype reads but contains no selected compact allocation. The emitted-module tests and Acorn runs cover that representation. Six JS-host products and two admitted Prepared host products were byte-identical across all variants. Four host refusals also matched. The merge queue provides the broader edition check.
