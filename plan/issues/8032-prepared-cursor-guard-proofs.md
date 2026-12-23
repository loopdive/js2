---
id: 8032
title: "Carry a checked string view and cursor through a preceding skip loop and token dispatch"
status: done
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: m
feasibility: hard
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7981, 7996, 8017, 8026, 8029, 8030, 8031]
assignee: "ttraenkler/codex"
---

# Carry one checked string view and cursor through a skip loop and token dispatch

## Evidence

On 16 December, all 2,733 tracked compiler, fixture, example and configuration blobs of the measured baseline matched main `1f4e5abda8c6e`. Its O4 SHA-256 was `e7d2f6d29bf5b996f70494221e3b1ae0bc3a51fbd48ba850b71260cc92c2d7e6`. The unmodified Acorn 8.16.0 self-parse measured 30.41 ms warm with a duplicate at 30.22 ms, direct Wasm at 71.54 ms and native JS at 3.99 ms. In a separate profile with plan 8031 applied, 9,156 of 19,920 samples fell in the token chain. The outer method performed 167,556 own-property searches and 182,005 SameValue calls. A post-O4 diagnostic on that combination found that a region-wide miss on a displaced slot kept failing at the same site, whereas a local resolver let 247,508 out of 247,587 subsequent probes use a direct cell. Checking private method identity and exact cells together reduced paired time by 1.27% across six groups with substantial control variation. The effect of carrying the cursor between the two operations is unmeasured.

## Implementation Plan

1. In `src/ir/analysis/ascii-prefix-loop.ts` prove a preceding conditional call to an immutable source identity whose entire body is a proved cursor switch. Reuse its ASCII consume and exit masks only when the cursor fields match. Keep the existing region for unrelated bodies and reject ambiguous evaluation or writes.
2. In `src/ir/ascii-prefix-lowering.ts`, `src/shared/contracts/ascii-token-region.ts` and `src/ir/runtime/ordinary-object-callables.ts`, pass the extra proof and live operands to the standalone operation. Preserve the context producer, source branch effects and fallback order. In `src/runtime/wasmgc/values/advance-ascii-prefix-body.ts` carry the checked flat string, i32 position and code unit from the loop into dispatch. Authorize every live method and field before committing. Keep cold cases and all dynamic behavior on the original path.
3. In the WasmGC backend (`src/backend/wasmgc/program/fused-property-read.ts`, `src/backend/wasmgc/program/native-realm.ts` and related helper modules), retain existing layout bindings and add local resolution only for surviving ordinary lookups. A masked slot is a hint. Check the exact live key and recover at the original lookup on every miss. Compare compiler-private identities without changing JavaScript equality. Register new backend modules in `scripts/compiler-boundaries.json`.
4. Prove activation and correct recovery in standalone tests under `tests/`, including changed methods, shadowing, displaced slots, getters, exceptions, comments, Unicode, EOF and no skipped whitespace. Compare the source variants independently and together on the complete warm parse with a duplicate, direct and V8. Verify raw and optimized ASTs, public API, token streams, mutations, JS-environment output and scoped test262 outcomes. Report footprint, startup, cold and warm time separately.
5. After the first full-parse trace, include the context producer's guarded array-tail lookup in the same backend pass. On main `0ed39db4fe78d` it performs 135,846 own lookups per parse. Test the live receiver, length and indexed descriptor with the same local fallback in `tests/prepared-array-tail-read.test.ts`. Compare this addition with the preceding changes in isolation before enabling it.

## Result on 16 December 2026

The standalone Prepared path can keep a flat string view, a signed i31 position unpacked to i32 and one code unit across a conditional method call and the following dispatch. The caller has already checked an own data flag on its options object. In a callee with the same proven receiver path, the switch evaluator can reuse that negative branch. It grants no such fact to the separately callable loop. Only the cursor can change before the exit. A key that might alias that write disqualifies the region.

The context producer runs once. Before committing, an unproved effect, EOF, non-ASCII input, changed source method, accessor or invalid field sends control to the source condition. If punctuation selection misses after the cursor and start have been published, execution enters the ordinary dispatch for the same code unit. The prefix is never replayed. The original methods remain callable independently.

The backend retains existing receiver bindings. On remaining cursor lookups it checks the exact key and live cell at a hinted slot. It falls back locally to the ordinary lookup, including on an unmaterialized map. A reference match proves equality only for two checked private string carriers. Distinct carriers take the original SameValue path. No assumption survives a call into user code.

### Independent changes and their interaction

On main `1f4e5abda8c6e`, all 2,733 measured source and fixture blobs matched the checkout. All times below are milliseconds for the unmodified Acorn 8.16.0 distribution parsing its own 230,975 bytes as an ECMAScript 2025 module on arm64 Node 25.9.0. SHA-256 of both source and input was `efb0124a960b34d53f9928c4926bfcfd300bb6a3d7ab64ee949b3a8bed1c7e5f`. Each experiment used six rotated forward/reverse groups, 20 warm-ups per lane and 15 interleaved blocks per group. Warm wall time is the median of group medians. Paired percentages compare each block with its two controls before taking medians. Counter runs, heap checks and disassembly were separate.

| Variant | Warm ms | Paired time change | Original skip calls | O4 bytes |
| --- | ---: | ---: | ---: | ---: |
| Main | 30.074 | — | 41,891 | 2,916,050 |
| Duplicate | 29.911 | −0.03% | 41,891 | 2,916,050 |
| Loop fusion alone | 30.556 | +1.75% | 4,984 | 2,916,432 |
| Cell and identity proofs alone | 29.806 | −0.67% | 41,891 | 2,917,326 |
| Both without the caller's flag | 29.926 | +0.47% | 4,984 | 2,917,812 |
| Both with the caller's flag | 29.205 | −2.60% | 595 | 2,917,812 |
| Direct Wasm | 69.759 | — | — | 2,925,509 |
| Native JS on V8 | 4.185 | — | — | — |

The final combination reduced time in all six paired groups, by 1.85% to 4.12%. The caller fact allowed another 4,389 skips to stay in the same region without increasing the binary size. It also avoided the extra generic work after a miss. With the two optimizations but without this fact, `nextToken` performed 9,968 unbox calls. With it, only 1,190 remained. Total ordinary findOwn calls went from 685,681 on main to 438,165 and SameValue calls from 326,800 to 112,397. Live cell probes remain. Allocation estimates were effectively flat at 10.96 MB per parse and 6.28 MB retained per AST.

### Machine code and remaining work

The ARM64 TurboFan body for `nextToken` grew from 12,024 to 14,128 instruction bytes in this first comparison. Static loads rose from 994 to 1,138 and conditional branches from 441 to 541. Native JS used 3,912 or 4,056 bytes with six inlinees. The separate `skipSpace` body was still 35,804 bytes versus 2,104 for JS. The lower call count helps, but copying live checks into a hot function can still cost code space.

V8's `LoadElimination::ReduceLoadField` consults the incoming effect state and checks representation compatibility. `PropertyAccessBuilder::BuildCheckMaps` and `BuildLoadDataField` use layout information, with dependencies for stable prototypes. The equivalent opportunity here is to specialize the constant operand tuple, keep positive descriptor bindings on the promoted receiver and retire them on structural changes. A prototype identity alone cannot prove that a method or descriptor is unchanged. Check payload and writability live until every relevant writer can invalidate that proof.

### Combined result on main after the shared field tests landed

The comparison uses main `0ed39db4fe78d` with [the earlier field guards](https://github.com/loopdive/js2/pull/8111). All 2,734 tracked source, fixture, example and configuration blobs matched the base. The tested implementation matched all 2,735 corresponding blobs in the candidate checkout. Baseline O4 SHA-256 `6f81c1c522a685fb294b3044fed8229a4a91024cc386cdb4a5d4587766eaca6e`. Final O4 SHA-256 `53310ed4e8fbe9e1e5c2e081df876bc464b2fce81ad3d999f57e2d9b39bdf066`.

| Variant | Compiler | O4 | Harness | Read/hash | Load or module compile | Init | Cold parse | Warm parse | Warm CPU | O4 bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Main | 30,037 | 29,908 | 31.61 | 1.53 | 9.77 | 21.31 | 112.14 | 29.702 | 29.692 | 2,917,148 |
| Cursor and flag | 35,479 | 38,232 | 31.92 | 4.97 | 9.41 | 20.73 | 109.15 | 28.777 | 28.775 | 2,918,910 |
| Also guard the context producer | 42,753 | 32,158 | 31.88 | 3.53 | 9.57 | 21.45 | 112.21 | 28.463 | 28.458 | 2,919,148 |
| Same cursor without plan 8031 | 32,165 | 40,563 | 31.37 | 3.57 | 9.47 | 21.24 | 112.24 | 28.960 | 28.946 | 2,917,812 |
| Direct Wasm | — | — | 31.96 | 4.09 | 7.10 | 23.94 | 260.01 | 70.467 | 70.292 | 2,925,509 |
| Native JS on V8 | — | — | 31.24 | 1.71 | 2.12 | 0.05 | 16.58 | 4.154 | 4.112 | — |

The duplicate measured 29.581 ms. Relative to the two controls the cursor change measured −3.19% paired and the complete change −3.63% (−4.73% to −3.01%). Within the same blocks the extra array-tail check saved 0.99% versus just the cursor change. It reuses the same exact-cell probe, including the original recovery for displaced keys. Each of the six groups improved. Overall speed was 0.146× V8 and 2.48× the archived direct path. The historical 17.2 ms result remains faster. This run does not establish parity with that archive.

Compiler and Binaryen measurements are single builds under varying background load. O4 used the existing optimizer, which omits the unsupported flatten pass for try_table. The raw module grew 2,802 bytes and the optimized module grew 2,000 bytes. Median allocated bytes per parse were 10,952,316 on main, 10,957,541 with the change, 23,659,947 for direct and 5,333,318 for V8. Retained bytes per AST were 6,283,928 on main, 6,283,927 with the change and 3,772,249 on V8. The direct driver only measured allocation.

In a separate instrumented parse, array-tail ordinary lookups fell from 135,846 to 4,462. Across the module the count fell from 685,681 to 306,781. The extra change had no effect on the measured ARM64 sizes of nextToken, skipSpace and readWord1. Of 24,200 CPU samples across three processes with 48 warm parses each, 44.99% included the token chain, 87.20% the expression chain and 7.05% the AST creation chain. These stacks overlap. Only 0.37% included skipSpace. The three generic property readers still accounted for 16.20% of self samples, with the outer updateContext the most frequent nearest mapped source (327 samples, distinct from the individual callbacks). Those samples identify where to investigate next, without assigning milliseconds from a different run.

### Correctness

- Unmodified Acorn matched 23 complete ASTs and both public API cases before and after O4 on each IR variant. All tested IR artifacts had zero imports and the required Prepared builds had no aborted bodies. For the final candidate, each of the parser and tokenizer streams matched 41,890 tokens, raw and optimized. Each rejected all four deliberate mutations. Fifteen JS-environment binaries matched byte-for-byte, with the same eleven refusals.
- The scanner fixture checks 22 cases against Node, including `String.prototype.charCodeAt` replacement, re-entry, throwing getters, live options, non-ASCII input, EOF and missing or replaced methods. A diagnostic copy forces exact-key and identity misses. It verifies local recovery without rerunning the prefix. The array fixture checks eleven cases including an indexed getter, two different receiver getter results, holes, a very large length and local recovery.
- The scanner, previous field optimization and adjacent helper tests passed, with 20 checks across nine files on the cursor build. After adding the array-tail producer and sharing the diagnostic code, the two affected files passed all three checks with Prepared validation enabled.
- All 337 scoped test262 results matched main for status, compiler verification, reaching the test, diagnostics and recorded binary lengths. The scope included switch, while, charCodeAt, property accessors, array expressions and member access, top-level Array tests, at, pop and three staging cases. Both runs returned failure status with the same 75 compile errors and 44 execution failures. Of 218 passes, 132 had verified IR execution and 86 did not. These scripts did not demonstrate activation. The closed-module fixtures and full parse counters above did.
