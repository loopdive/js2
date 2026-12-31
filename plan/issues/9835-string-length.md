---
id: 9835
title: "Avoid copying strings when a consumer needs only their length"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: high
feasibility: medium
task_type: performance
area: ir
goal: npm-library-support
related: [9392, 9831]
---

# Avoid copying strings when a consumer needs only their length

## Problem

The dynamic clsx driver reads the length of a string built with conditional appends. Its WasmGC profile spends over a third of samples in the binary concat helper. The driver also constructs its input, so separate that work from the library call.

## Implementation Plan

- Trace the result through Prepared IR, including locals, conditional control flow and implicit conversions. Check when a consumer needs the text or can observe coercion. Preserve null handling, evaluation order and exceptions.
- Compare keeping only lengths with delaying copies. Preserve observable text for any escaping value. Where the consumer is in a separate function, use projectStringLengths in src/ir/passes/project-string-length.ts after unrolling and before append batching in src/ir/prepared-program/program-middleend-ir.ts. Build a private function with a numeric accumulator in src/ir/passes/length-version.ts and preserve the original callable. Register the copy in the shared IR identity contracts. Both native backends use the same pass.
- Measure dynamic and prepared inputs against main, V8 and direct Wasm. Exercise both targets with Unicode, branching, loops, exceptions and text consumers. Report byte size separately.
- Quality requires one shared projection with no backend recognizers. Share the immutable append test with batching, the allocation protocol with function copying, and overflow handling with ordinary string operations.

## Implementation

After unrolling, look for direct calls where only a string cast and a length read use the result. Prove the accumulator starts empty and that every use needs only the length or truth value. A private version returns the UTF-16 length. All other callers keep the original function. The pass runs before append batching in the shared Prepared IR for WasmGC and Linear. A limit of 256 SSA values bounds cloning per builder. Compact mode skips it.

Reuse immutableConcat to recognize appends, the IR copy and allocation registry for new identities, and the shared native limit and RangeError path. Each append checks overflow before any later effects. Ambiguous string operands, observable prefixes, early returns and opaque operations keep ordinary string construction. No package names or input patterns enter the compiler.

## Measurements

Node 25.9.0 on 2026-12-26. Compared with main at `59b09226d362e`. Each process rotated the order of main, the change, V8 and direct standalone Wasm with IR disabled. Two processes started in opposite orders. Three warm batches preceded 12 measured batches of 3,000,000 calls per lane in each process. The full-text control used six measured batches of 180,000 calls per process. Checksums matched V8. Times are medians. Time saved and relative speed use paired ratios. Some tests and builds ran concurrently.

| clsx consumer | Backend | Main ns | Change ns | Time saved | V8 ns | Speed vs V8 | Direct ns |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Dynamic length | WasmGC | 69.10 | 45.63 | 34.1% | 22.91 | 0.504× | 270.33 |
| Dynamic length | Linear | 65.80 | 39.07 | 40.6% | 23.35 | 0.596× | 276.54 |
| Prepared inputs, length | WasmGC | 47.55 | 24.84 | 47.6% | 15.74 | 0.631× | 81.33 |
| Prepared inputs, length | Linear | 45.46 | 17.99 | 60.5% | 15.69 | 0.873× | 81.12 |
| All characters | WasmGC | 140.04 | 138.92 | 0.4% | 77.11 | 0.553× | 273.95 |
| All characters | Linear | 122.14 | 122.37 | -0.2% | 71.96 | 0.587× | 272.28 |

The dynamic driver from scripts/generate-npm-compat-report.mjs builds a fresh argument from seed 3748 and the index. The prepared driver alternates two strings made once per batch from seed 3751 and appends the same second argument, "bar". The length versions won all 24 pairs in each comparison. In separate instrumented WasmGC copies, binary concatenations dropped from 15 million to 6 million per dynamic batch. All remaining calls had an empty left input. Both checksums were 58,888,890.

The full-text driver sums every UTF-16 code unit using charCodeAt. Both targets produced byte-identical O4 modules before and after the change for this control and the cookie driver. Timing differences for the full-text control show measurement scatter. There is no evidence for a speedup when callers need the string.

### Build and startup

Dynamic driver, standalone O4. Compiler and optimizer times are medians of four builds per variant. Module construction, instantiation including module initialization and the first one-iteration call each have only two samples. The harness column measures an empty batch call. These costs are separate from steady-state time. The dynamic modules grew by 297 and 976 bytes respectively. More samples are needed to isolate compile cost.

| Backend | Version | Compiler ms | O4 ms | Module ms | Init ms | First ms | Harness µs | Bytes |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| WasmGC | Main | 578.8 | 222.4 | 0.373 | 0.124 | 0.448 | 1.88 | 67,505 |
| WasmGC | Change | 576.4 | 217.6 | 0.301 | 0.110 | 0.447 | 2.29 | 67,802 |
| Linear | Main | 366.6 | 204.2 | 0.236 | 0.045 | 0.439 | 2.21 | 93,049 |
| Linear | Change | 373.1 | 210.9 | 0.197 | 0.055 | 0.423 | 2.88 | 94,025 |

## Validation

66 focused tests passed on the updated branch. A separate suite for guessed parameters still has four failures in AST lowering that also appeared on the original base. The targeted Test262 comparison on 1085356046b1d and the change before updating main passed the same 655 cases, including 620 verified standalone IR executions and 35 expected syntax errors. The review caught a nested early return that could produce a string in a numeric version. The pass now refuses that case and both backends have regression coverage.
