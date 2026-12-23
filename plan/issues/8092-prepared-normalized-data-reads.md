---
id: 8092
title: "Read live own data after normalizing a Prepared property base"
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
related: [7756, 7981, 8032, 8090]
assignee: "ttraenkler/codex"
---

## Problem

The fused Prepared reader probes an ordinary base before selecting the ECMAScript property holder. A primitive misses that probe. Even after normalization selects the current realm prototype, reads always enter the full lookup. Replacing a prototype method or installing a getter must remain observable. Remembering a builtin target across operations would require invalidation.

On 16 December 2026 the full standalone Acorn 8.16.0 parse on ARM64 made 395,002 fused reads. Of 54,055 full lookups, 52,021 read methods from primitive strings. The measured compiler sources match main `aecce7f1c29f2` after the shared store landed. The optimized reference hash is `d0f4cc7e9ed989ff9a8e14982a6e29196870ed8c16487f1186a0add775ff3f0f`.

## Implementation Plan

- In `src/backend/wasmgc/program/inline-own-data-read.ts`, reuse the validated own-data prefix of the real getter. Build an empty block with a successful return and a local exit on any miss. Decline an unrecognized body.
- In `fusePropertyReads` in `src/backend/wasmgc/program/fused-property-read.ts`, try this block only after the existing normalizer has selected the base. Retain the evaluated receiver, key and error ordering. Keep the existing slow continuation for accessors, deleted entries and collisions. Leave index and length admission untouched.
- Verify with a standalone fixture that executes the emitted path, changes descriptors, throws from a getter, replaces a method while evaluating arguments and observes receiver identity. Compare against native JS and measure real data hits and fallbacks in an instrumented copy.
- Check AST, token and API agreement, mutation behavior, selected Test262 verdicts across editions, unchanged JS-environment output and separate timing, size and heap measures. Use native V8 and direct Wasm in full warm comparisons. No benchmark-specific constants or external imports.

## Results

The shared helper now checks the selected holder's current data slot. It reuses the ordinary reader's restricted probe and the existing local remapping. The original receiver remains live for getters. This adds one probe in the shared helper and zero per-site caches.

Three instrumented warm parses of the same O4 artifact each found 52,007 new hits. All were primitive string reads. Of 52,021 string lookups, 14 `indexOf` calls missed on key identity. Of 22,317 function receivers, all left the added block at the object test. Full lookups in this helper fell from 54,055 to 2,048. Total direct Wasm calls fell from 7,138,863 to 6,930,835. Counts came from a separate replay.

### Complete parse

Unmodified Acorn 8.16.0 parsed its 230,975 source bytes as an ECMAScript 2025 module on Node 25.9.0, ARM64. Each process rotated the order with its paired reverse, used 20 warmups and 15 measurement blocks, retained the AST in the guest and returned 422 top-level statements. Compiler and Binaryen columns are single builds in seconds. Other times are medians in milliseconds. Binaryen omitted its unsupported flatten pass for try_table. A historical direct binary was available without a compiler timing.

| Variant | Compiler | O4 | Harness | Read/hash | Load/compile module | Init | Cold | Warm | Wasm bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Main | 32.16 | 30.94 | 33.04 | 1.57 | 10.14 | 21.93 | 120.12 | 22.64 | 2,909,622 |
| Identical control | — | — | 33.37 | 1.56 | 9.98 | 21.22 | 116.39 | 22.64 | 2,909,622 |
| Normalized own data | 31.59 | 30.37 | 33.18 | 3.50 | 9.79 | 21.40 | 114.65 | 22.07 | 2,909,737 |
| Direct Wasm | — | — | 33.71 | 4.31 | 7.30 | 25.12 | 278.04 | 73.25 | 2,925,509 |
| Native V8 | — | — | 33.31 | 0.96 | 2.29 | 0.06 | 17.19 | 4.05 | — |

The median paired time change relative to both controls was −2.40% in 12 groups, all favorable, with a 95% group bootstrap interval from −3.34% to −1.83%. A separate ten-group comparison gave −1.32% with ten wins. The normalized probe reached 0.184× V8 and added 115 bytes. Retained bytes per AST were identical at 5,788,723. The separate allocation estimates were 10,350,212 bytes per parse on main, 10,333,755 with the probe and 5,693,821 in V8.

In the same 12 groups, sharing receiver proofs between consecutive method guards took 22.48 ms alone and 22.18 ms with this change. The latter was 0.46% slower in paired comparisons with the normalized probe alone. Its ARM64 nextToken body had 11 fewer conditional branches but 14 additional static stack loads. The two improvements did not add up. This patch keeps only the normalized probe.

### Validation

The measured optimized candidate has SHA-256 `8f149ccc0771a0c4066193fee0ccdcb92a08755f1739bf0516f4ea65eff93a3c`. Both raw and O4 matched 23 ASTs and two public API cases each. The 49 existing mutation controls and 18 focused receiver and descriptor cases passed. The committed regression exercises both immediate data returns and slow continuations in an instrumented copy, and checks the uninstrumented binary against fresh native JS realms.

The selected 320 cross-edition Test262 cases matched main file by file on verdict, diagnostics, execution path and abort bodies. There were 102 passes, 42 failures and 176 compilation errors on both sides. All 26 JS-environment controls matched byte for byte, including refusals. The complete edition gates remain with CI.

Both parser callbacks and the tokenizer agreed on all 41,890 tokens before and after O4. Each stream rejected four deliberate corruptions. The final compiler rebuild matched all 2,454 tracked source files and reproduced the measured raw module byte for byte (SHA-256 `fa5ac35997b9b981bee77aed6b19d5e4926c38bde38406f4518f27f94958315b`).

One additional test deleted `String.prototype.charCodeAt`, changed the parent of `String.prototype` with `Object.setPrototypeOf` and called the inherited method. It passes in native JavaScript. Both unchanged main and the candidate trap in `__js_value_unsupported_at`. That existing dispatch limitation remains open.
