---
id: 8069
title: "Reuse proven Number payloads across dominated operations"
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
related: [8060]
assignee: "ttraenkler/codex"
---

# Reuse proven Number payloads across dominated operations

## Evidence

On 16 December 2026 the full Standalone Prepared IR build of Acorn 8.16.0 at main `bf13b13d38951` made 1,034,560 Number tests and 435,699 calls to unbox a number during one parse of its own source. The raw Wasm counters were inserted in a separate copy. A previous prototype projected numbers even for tests whose value was never consumed and required the property normalizer to be present. Common numeric comparisons also occur without property reads.

## Implementation Plan

- Register the standalone numeric carrier identities independently in `prepareIrProgramPresentation` and preserve them when copying a module. Validate the final GC signatures and the immutable numeric field before emitting a helper.
- In `number-regions.ts`, track the current definition of each tested local through structured Wasm. Introduce a payload only when a dominated consumer actually needs it. Kill a fact on reassignment and account for partially executed writes, loop backedges and shared instruction lists.
- In `number-projection.ts`, classify signed i31 and boxed f64 carriers without coercion. Keep the original primitive conversion and the dynamic path for every other value. Avoid retaining the result of an object conversion or assuming a field has stayed unchanged across a call.
- Run the pass after receiver specialization and before the profiler fingerprints the module. Validate control flow, numerical boundaries, side effects, results across editions, byte equality of the JS environment, Acorn ASTs, tokens and API. Measure the warm parse against identical main controls, direct Wasm and native V8 independently from build time, startup, bytes and allocation.

## Result

Each physical function gets a table of locals tested for Number and the writes in its nested instruction lists. The first test only requests a payload if a dominated use needs it. On a hit, the classifier returns an i32 success flag and the exact f64. On a miss, the original branch still decides whether and when to coerce. Writes kill the proof at joins, loop backedges and exception boundaries. A list shared by multiple parents starts without inherited facts. A call may mutate objects, but cannot reassign the caller's local or change the immutable Number payload.

The new pass runs after property and invocation specialization even when no property normalizer was needed. It preserves the original profiling boundary and leaves imported modules alone. It does not carry a property value across two separate reads.

## Full parse on 16 December 2026

Acorn 8.16.0 parsed its unchanged 230,975 bytes as an ECMAScript 2025 module on Node 25.9.0, ARM64. The main snapshot was `bf13b13d38951`. The branch base `0af7bfaaea85b` had the identical source tree under src. All 2,440 candidate source files matched the benchmark tree after formatting. Ten groups rotated and reversed the order. Per process there were 20 warmups and 15 blocks of two full parses. The paired median against the two identical controls was 3.69% faster, winning nine groups out of ten. The control-to-control median difference was 0.31%. The candidate reaches 0.160 times native JS throughput.

| Build | Warm ms | First parse ms | Module bytes | Allocated bytes per parse | Retained bytes per AST |
| --- | ---: | ---: | ---: | ---: | ---: |
| main | 25.764 | 108.75 | 2,885,719 | 10,954,970 | 6,283,927 |
| main copy | 25.778 | 108.50 | 2,885,719 | | |
| Number regions | 24.747 | 106.86 | 2,872,774 | 10,957,155 | 6,283,929 |
| Historical direct Wasm | 71.102 | 271.87 | 2,925,509 | 23,660,088 | |
| Native JS on V8 | 3.966 | 17.08 | | 5,982,671 | 3,746,822 |

| Build | Compiler s | Binaryen O4 s | Process and harness ms | Read and hash ms | Module load or compilation ms | Initialization ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| main | 30.60 | 29.53 | 32.47 | 1.52 | 9.82 | 21.62 |
| Number regions | 29.23 | 29.20 | 31.93 | 1.50 | 9.82 | 21.78 |
| Historical direct Wasm | | | 32.37 | 1.52 | 7.24 | 23.92 |
| Native JS on V8 | | | 32.27 | 0.39 | 2.27 | 0.06 |

The compiler and Binaryen columns are single observations. O4 omitted the unsupported flatten pass for try_table. Raw Wasm grew by 7,758 bytes. O4 shrank by 12,945 bytes. Allocations and retained bytes were effectively unchanged. Memory, execution counters and disassembly came from separate runs. Main O4 SHA-256 was `c0f629b81bc5462d99d249bb5c9d3c4608718935b4a7d04797798c174fee7173`, candidate `c503ca53aaac7a2d8d2108224e279f4ff47f1a76ad60aedb247c47ad2b6c34a3`.

Whole-parse O4 unbox calls fell from 435,699 to 86,791, reference tests from 19,665,920 to 17,969,830 and conditional operations from 56,944,292 to 55,324,295. Total direct calls rose from 7,499,346 to 7,589,475 because classification now has its own helper. In the ARM64 TurboFan output, readInt shrank from 17,328 to 16,556 bytes. Native JS used 2,624 bytes. The nextToken body stayed at 15,120 bytes in both Wasm builds. Its remaining work includes 167,567 own-layout lookups per parse.

## Verification

- Two focused Vitest files exercise reassignment, shared bodies, joins, backedges, exception handling, signed zero, changing valueOf, recursion and conversion order. Nineteen expressions run in the actual standalone output and an instrumented copy, both with and without property-read normalization. An independent harness also matched V8 on 47 cases in each mode.
- Both main and this candidate recorded 405 passes, 48 runtime failures and 113 compile errors in 566 targeted test262 files. Their individual verdicts, execution paths, errors and abort information were identical. The existing failures make each shard exit 1. This is a scoped comparison across 403 ES5, 75 ES2015, 62 ES2020 and 26 unclassified cases. The selection covers relational operators, assignment, loops, comparisons, Object.is and the Number predicate methods. The JS-environment controls matched on 15 module hashes and 11 refusals.
- The full Acorn corpus returned all 23 exact ASTs and both API results before and after O4. Module imports and aborted function bodies were both zero.
- In the optimized token driver the tokenizer and parser each reproduced all 41,890 expected tokens, including EOF. Each stream rejected all four deliberately altered expectations.
