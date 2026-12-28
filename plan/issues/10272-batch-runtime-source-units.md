---
id: 10272
title: "Batch runtime UTF-16 input for the Prepared parser benchmarks"
status: done
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: benchmarks
goal: performance
related: [7682, 8054, 9235]
---

# #10272 — Batch runtime UTF-16 input for the Prepared parser benchmarks

## Problem

The Node runner transfers a fresh source string on each warm call of the
Acorn page benchmark. The current loader fills an array and spreads 32
arguments per call. The input transfer takes roughly 12% of the profiled
run. The standalone compiler can consume 64 numeric arguments of
String.fromCharCode without building an argument vector.

## Implementation Plan

- Share the definition of the block exports in the runtime input driver.
  Preserve the 32-unit export for Wasmtime and native code, plus the
  single-unit interface for smaller and older modules. Keep a single
  reset, accumulator and finish sequence for all hosts.
- Let the JavaScript loader use a wider export where available. Always
  transfer the full live input inside the same timed interval. Keep the
  original parser, settings, error checks and statement count.
- Test code units at the actual Wasm boundary, including lone surrogates,
  pairs spanning blocks, empty input, equal-length replacements and tails.
- Compare unprofiled and trained builds separately. Measure the complete
  warm parse with interleaved byte-identical copies, thread CPU and module
  size. Account for the difference between the npm and Acorn page drivers.

## Acceptance

Require unchanged trees, token stream and mutation results on the Prepared
path. Verify the old exports work independently of the wider entry.
Report incremental savings over the previous driver and cost in bytes.

## Results

The control was built from main with the original driver. The candidate
uses the same Prepared standalone compilation, ES2025 and O3, without
training. Both parse arbitrary runtime input. The timing includes sending
the entire original Acorn 8.16.0 text each time. The 230,947 UTF-16 units
now need 3,608 wide blocks, one 32-unit block and three single units
instead of 7,217 blocks and three single units.

| Build | Median ± MAD (ms) | Thread CPU (ms) | Time / V8 | Module bytes |
| --- | ---: | ---: | ---: | ---: |
| Stock V8 | 6.640 ± 0.153 | 6.555 | 1 | |
| Original | 14.432 ± 0.273 | 14.152 | 2.163 | 1,159,675 |
| Wide blocks | 14.187 ± 0.180 | 13.778 | 2.085 | 1,163,395 |

On ARM64 and Node 26.15.1, the paired median fell by 2.90% wall and
3.03% thread CPU across six groups. All six groups favored the change
on both metrics. Each group used two independent copies of every build,
72 warmups and balanced neighboring pairs. Wall differences between
identical copies of the old and new modules were -0.82% and -0.78%.
The ratios are paired within measurement blocks. The medians of the
individual times need not have that ratio.

Input transfer fell from 1.395 to 0.949 ms. The two modules each execute
129,041,420 counted Wasm operations during the parse itself. In separate
TurboFan disassemblies the 64-argument export occupied 10,544 bytes and
the old 32-argument export 6,576 bytes. The old export remains available.
The npm comparison, which loads input before timing, should receive no
credit for this saving.

Both timed modules parsed 38 valid inputs in both orders on a single
instance and recovered after one rejected input. The separate instrumented
validation entry passed 23 exact tree comparisons, 41,890 tokens including
EOF, two API checks, three replacements and 361 mutations per build
(raw, O3, profiled O3). The retained validation corpus includes the
earlier native-messaging edge fixture. Only esbuild and Axios supplied
training data.

The focused npm and target suites passed 17 tests. A 98-unit input must
use blocks of 64, 32, 1 and 1 units. Reading every unit back from Wasm
checks unpaired surrogates, a pair split across a block, a NUL and a
2,050-unit input spanning the accumulation boundary. The same test
disables each optional block export to exercise the old callers.
