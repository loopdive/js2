---
id: 7970
title: "Reuse native index strings for exact unsigned decimal integers"
status: done
created: 2026-12-12
updated: 2026-12-12
completed: 2026-12-12
assignee: ttraenkler/codex
priority: medium
horizon: s
feasibility: easy
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
related: []
sprint: current
---

# Reuse native index strings for exact unsigned decimal integers

One instrumented full Acorn parse invoked the native decimal conversion 51,360 times. Every argument was an exact unsigned 32-bit integer, including 47,819 in the existing realm index-string pool's range 0–15. Test a round-trip guard on the Prepared WasmGC number-to-string adapter in modules that already own this formatter. Compare a source-built candidate with two identical control arms, retain the decimal fallback and check numeric boundaries, module size and startup costs.

## Implementation Plan

Expose the existing array index formatter's reservation from the realm inventory. The standalone program consumer passes this optional reservation to the number formatter during the existing fill phase. Authenticate it through the same physical module inventory before using its function handle. For an exact unsigned 32-bit integer the native adapter calls this formatter, sharing its existing primitive string constants for 0–15. All other numbers use the general conversion. Keep the existing instruction sequence when the module owns no array formatter.

Validate numeric equivalence across signed zero, non-finite, fractional, large and small values. Compare actual paired source-build timings and count allocations independently. Check the current Acorn corpus in raw and optimized binaries, protected compiler modes, resource ownership and unchanged bindings without arrays.

## Verification

Both source builds use main `b395ce944fb9d` and the same Acorn 8.16.0 corpus driver (SHA-256 `f2e0fb53c72a`). All 23 ASTs and both public API controls matched native JavaScript in the raw and Binaryen O4 modules. Both required Prepared builds reported zero abort bodies and zero imports. Raw size changed from 2,901,112 to 2,901,134 bytes. O4 size changed from 2,864,661 to 2,864,682 bytes. Two JS-host programs and their two direct standalone builds were byte-identical across the change. The array-free numeric conversion module was also byte-identical on the required Prepared path (17,350 bytes).

On separate diagnostic copies of both O4 modules, count each execution of flat-string and UTF-16 backing-array allocation instructions in function code. After initialization and a warmup parse, one full Acorn self-parse returned 422 in each module. Flat-string allocations fell from 82,598 to 34,779 and UTF-16 backing arrays from 103,287 to 8,050. This saves 143,056 WasmGC allocations per parse. Allocated backing-array elements fell from 350,949 to 250,299, saving 201,300 bytes of UTF-16 payload. Object headers, garbage collection and retained heap were outside the measurement. The native decimal adapters in the diagnostic copies returned the same code units as V8 for all 348 input numbers per build.

The timing run used the uninstrumented O4 modules in Node 25.9.0. Ten independent groups used separate processes per arm with alternating startup order and interleaved timing blocks under the shared benchmark lock. Each process ran 20 warmups and 15 blocks of two measured parses. Paired warm wall-time reduction against the identical baseline arms was 2.72% (95% bootstrap interval −0.49% to 7.07%) and 2.46% (−1.08% to 5.59%). Corresponding thread-CPU reductions were 3.26% (0.05% to 7.85%) and 3.79% (−0.13% to 7.62%). The allocation savings are established independently of wall-time improvement.

| Median (ms) | Baseline A | Baseline A duplicate | Candidate | Old direct O4 | Native V8 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Process and harness startup | 62.16 | 59.02 | 58.56 | 60.20 | 58.41 |
| Module compilation or JS load | 14.69 | 15.80 | 14.04 | 10.71 | 4.02 |
| Instance initialization or JS setup | 38.82 | 37.64 | 36.65 | 45.80 | 0.11 |
| First parse | 263.32 | 248.99 | 238.95 | 516.22 | 33.18 |
| Warm parse | 88.83 | 89.27 | 83.36 | 150.21 | 7.79 |

The separately recorded compiler runs took 57.26 s on the base and 66.00 s on the candidate. Their executions overlapped under machine load, so these two observations do not establish an effect on compilation time. Binaryen optimization took 52.39 s and 51.66 s respectively.

The focused numeric-key test and both existing formatter-ownership tests passed. The resource test suite had the same three independent inventory-mutation failures on the exact baseline and candidate (19 of 22 passed on each). Its signature, table and name corruption tests still detect each mutation when the physical transaction freezes. The optional key function now authenticates its transaction before any fill; a separate intentionally foreign token exercised the rejection. Independent review confirmed the unsigned formatter, signed zero, out-of-range fallback, pooled string type and public reservation boundary.
