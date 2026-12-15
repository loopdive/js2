---
id: 8011
title: "Keep bitwise results in i32 through integer consumers and truth tests"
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
related: [7683, 7992, 8010]
assignee: "ttraenkler/codex"
---

# Keep bitwise results in i32 through integer consumers and truth tests

## Evidence

On 15 December 2026 [native number forwarding](https://github.com/loopdive/js2/pull/8088) left two OR results per iteration in each of two scope lookups widened to f64 and immediately converted to an integer again. V8 on ARM64 keeps the mask in a register through OR and the flag test. The complete Acorn module has nine direct bitwise-to-bitwise edges in seven functions. A [standalone experiment](https://github.com/loopdive/js2/pull/7526#issuecomment-7751043702) eliminated 83,934 of the conversions in those two loops. Its O4 module was 1,091 bytes smaller. The paired warm timings did not establish a speed change.

## Implementation Plan

1. In `src/ir/passes/narrow-bitwise-results.ts`, identify JS numeric bitwise results whose only consumers require the low 32 bits. Include the exact truth test `abs(integer) > 0` when the magnitude has no other use. Preserve the final Boolean type, operand evaluation and JS conversions. Reject mixed numeric observations, nested exits and terminator escapes. Include unsigned right shift only where signedness is unobservable. Work from checked SSA values without matching source text.
2. Run `narrowBitwiseResults` in `src/ir/program-middleend-ir.ts` before the existing final cleanup for a single native standalone projection. Register the module in `scripts/compiler-boundaries.json`. Bound the consumer index by candidates rather than all program values. No additional cleanup round, runtime guard or helper.
3. Add positive and negative IR tests in `tests/issue-8011-prepared-integer-consumers.test.ts`. Check the emitted raw and optimized binaries against native JavaScript across edge inputs and mixed uses. Require exact AST, API and token agreement, token mutation detection, matched standalone test262 verdicts and byte-identical host output. Compare the full warm parse with matched controls, the old direct Wasm path and native V8. Report compile time, startup, machine code, module size and parse time separately.

## Result on 15 December 2026

The standalone Prepared path keeps the integer result through the next JS bitwise operation or through an exact nonzero test. The rewrite precedes the existing final cleanup. It does not duplicate that cleanup. The candidate index only records the incoming uses of bitwise results and possible absolute value intermediates. It does not cache mutable inputs. No additional host imports, fields or runtime guards are needed.

The two scope loops now keep their flag calculations in integers. Their property reads, argument evaluation and input coercions still run in order. This leaves a simpler input for subsequent field and call specialization. The change saves code space. There is no measured warm speedup, and module size alone does not establish a reduction in peak process memory.

## Paired self-parse

The ARM64 machine used Node 25.9.0 with V8 14.1.146.11-node.25. The unmodified Acorn 8.16.0 module is both the parser source and its input, with ECMAScript 2025 in module mode. The full parse returns 422 top-level nodes. The benchmark uses `tests/dogfood/acorn-prepared-paired.mjs`. The table shows the original controlled experiment. Native numbers is the predecessor that [landed on main](https://github.com/loopdive/js2/pull/8088) at `9dc213c3bab7`. Both is the combination delivered here.

Each group rotates fresh processes, with 20 warm-ups per process and 15 paired blocks of two full parses. There are six groups in alternating orders. Source and O4 times are single observations in seconds. Other times are milliseconds, with 30 warm observations per process. Direct Wasm is an existing O4 reference. For V8 the module column measures JS loading. Harness and first parse are separate from steady-state parsing.

| Variant | Source s | O4 s | Harness | Module | Init | First | Warm | Thread CPU | O4 bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Main 33044d436dd6 | 30.346 | 31.940 | 31.250 | 9.746 | 21.229 | 124.310 | 32.399 | 32.392 | 2,975,291 |
| Main duplicate | — | — | 31.526 | 9.795 | 21.281 | 123.967 | 32.445 | 32.441 | 2,975,291 |
| Native numbers | 31.777 | 31.494 | 31.706 | 9.804 | 21.528 | 125.619 | 32.270 | 32.251 | 2,974,719 |
| Integer masks | 29.653 | 31.788 | 31.815 | 9.901 | 21.391 | 126.230 | 32.124 | 32.128 | 2,974,200 |
| Both | 30.488 | 31.629 | 31.363 | 9.923 | 21.265 | 123.740 | 32.448 | 32.456 | 2,973,628 |
| Direct Wasm | — | — | 32.095 | 7.157 | 24.222 | 258.849 | 69.904 | 69.639 | 2,925,509 |
| Native V8 | — | — | 31.860 | 2.223 | 0.055 | 16.595 | 3.955 | 3.961 | — |

The combined paired wall change relative to the mean of two main controls is −0.45%, range −1.88% to +1.90%. The main duplicate alone measures +0.41%. The combined arm is +0.27% relative to native numbers and +0.88% relative to integer masks in paired blocks. Per-process medians and paired ratios answer different questions. There is no reliable latency improvement. Both together achieve 0.122× V8 and 2.15× direct Wasm. O4 size savings add exactly, 572 plus 1,091 bytes. The two scope loops shrink from 14,276 to 13,268 to 12,684 bytes of ARM64 instructions. The new stage keeps their 825 load and 168 direct call sites, so these still need attention.

Separate counters on shadow copies of the raw and O4 artifacts agree. Each has three identical full-parse counts after a warm-up. The new stage removes 84,362 executed `i64.reinterpret_f64` operations, 142,150 `f64.convert_i32_s`, 57,788 `f64.abs` and 57,788 `f64.gt` per parse relative to native number forwarding. In the two scope loops alone it removes 83,934 of the reinterpret operations at the start of the Wasm ToInt32 sequence. The two improvements act at different edges. The mask optimization can run independently.

## Production verification

A build of the exact source committed as `4b053d762d9ed` produced byte-identical raw and O4 artifacts to the combined arm. A fresh compile took 31.488 s plus 34.367 s to optimize. These are individual observations. Binaryen omitted its unsupported flatten pass for standardized `try_table`. The subsequent merge of main changed no compiler, test or script source. The token driver ran on `23f9ee9c25de6`.

| Input or output | SHA-256 |
| --- | --- |
| Acorn source and parse input | `efb0124a960b34d53f9928c4926bfcfd300bb6a3d7ab64ee949b3a8bed1c7e5f` |
| Corpus driver | `f2e0fb53c72abdd2e3d52015d99604a8f90067f02a4999167829e00490fc7cf2` |
| Raw, 3,003,665 bytes | `78753adb9aacab1cc0d72972a0d576818ecafb954922491641d75a303f954b4e` |
| O4, 2,973,628 bytes | `4b783994eb5a398972da8e8587843c7f9906ee02ac1fb6d0dc41ca6b028635cc` |

- All 20 new unit tests passed. The wider five-file run had 92 passes, two skips and two failures. Both failures also reproduced at `5eb1751f775c` in the typed bitwise composite suite. They concern the scratch-local count and the checked-in Fibonacci fixture.
- Both raw and O4 standalone builds passed 23/23 exact AST comparisons and 2/2 API cases with zero imports. The raw report had no abort bodies. The tokenizer and parser streams matched all 41,890 entries each, and each stream detected four deliberate mutations in both builds.
- Eight edge functions over 4,096 argument tuples each matched native JavaScript in all 32,768 observations per build. Their Prepared IR included 13 JS bitwise operations with i32 results. An unsupported mutable-closure input was refused by both arms and excluded from this total. Nine ordinary host modules and two Prepared host modules retained identical bytes. Seven Prepared refusals were identical.
- The 398 targeted test262 files matched the predecessor in status, diagnostic, compiler path verification and whether execution reached the test. Both runs had 340 verified standalone passes, six negative parse passes, 22 runtime failures and 30 compile errors. No file was skipped. No emitted binary length changed on this sample. Its role is regression detection. The edge cases, machine code and dynamic counts provide the activation evidence. Full edition checks remain with CI.
- Typecheck, Biome, inventory, dialect, LOC, function budget, oracle, issue and coercion checks passed. The dead-export check verified preservation only because of existing dynamic imports. Independent review confirmed the Boolean type, mixed-use rejection, nested exits and unsigned value handling after revision.
