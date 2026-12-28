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

The control uses main through PR #10051. The candidate adds the
wide loader and export from this change. A second pair uses the same
two drivers on the compiler changes in PRs #10032 and #10047 with
profiles from esbuild and Axios. The benchmark entry from PR #10042
reproduced the trained wide module byte for byte. The full Acorn
8.16.0 self-parse was held out of training. No parser text is
embedded as benchmark input.

A local paired runner follows the timing boundary in
`scripts/acorn-bench-child.mjs`. Each sample transfers the full text
and calls parseSource. The npm lane preloads the input and should get
no credit for this saving. On ARM64, Node 26.15.1, ES2025 and O3, each
of 12 groups used two fresh processes per build, 72 warmups, a discarded
pass and 24 balanced blocks of two measured calls per process.
Every pair of neighbors occurred equally often. The ratios are medians
of within-block ratios, summarized first within each group and then
across groups.

| Build | Median ± MAD (ms) | Thread CPU (ms) | Time / V8 | Module bytes |
| --- | ---: | ---: | ---: | ---: |
| Stock V8 | 7.093 ± 0.193 | 6.938 | 1.000 |  |
| Main | 14.898 ± 0.468 | 14.503 | 2.135 | 1,159,675 |
| Main + wide blocks | 14.431 ± 0.443 | 13.955 | 2.054 | 1,163,395 |
| Compiler PRs with PGO | 11.379 ± 0.405 | 10.892 | 1.622 | 1,305,919 |
| Compiler PRs + wide blocks, no PGO | 14.004 ± 0.508 | 13.503 | 1.991 | 1,165,151 |
| Compiler PRs with PGO + wide blocks | 11.156 ± 0.384 | 10.748 | 1.567 | 1,309,601 |

With the wide loader fixed, the compiler PRs without profiles saved
3.37% wall time versus main with the same loader. Adding profiles
saved a further 21.16% versus the same compiler PRs without profiles.
Those gains belong to the separate compiler work.

The two comparisons below isolate the change to input transfer. Negative
deltas mean lower time. The last column compares byte-identical copies
within each lane before and after the change.

| Control | Wall | Thread CPU | Faster groups | Transfer ms | Copy differences |
| --- | ---: | ---: | ---: | ---: | ---: |
| Main | -3.71% | -4.21% | 12/12 | 1.412 → 0.981 | +0.94% / -1.67% |
| Compiler PRs with PGO | -3.42% | -2.32% | 12/12 | 1.364 → 0.939 | -0.93% / -0.07% |

Transferring 230,947 UTF-16 units now needs 3,608 wide blocks, one
32-unit block and three single units instead of 7,217 blocks and three
single units. The parse itself still executes 129,041,420 counted Wasm
operations on main and 127,456,393 with the profiled compiler changes.
Separate TurboFan disassemblies put the wider export at 10,544 bytes
and the 32-argument export at 6,576 bytes. The old entry remains available.

The two modules without training matched the top-level counts for
38 valid inputs in both orders on one instance and recovered after a
rejected input. A separate validation entry passed 23 exact tree
comparisons, 41,890 tokens including EOF, two API checks, three input
replacements and 361 mutations per build (raw, O3, profiled O3).
The retained validation corpus includes the earlier native-messaging
edge fixture.

The focused npm and target suites passed 17 tests. A 98-unit input must
use blocks of 64, 32, 1 and 1 units. Reading every unit back from Wasm
checks unpaired surrogates, a pair split across a block, a NUL and a
2,050-unit input spanning the accumulation boundary. The same test
disables each optional block export to exercise the old callers.

Fifteen additional UTF-16 round trips passed on linear memory without
LLVM. On this host the linear LLVM link failed on both main and this
change because the LLVM object references a missing `__stack_pointer`.
This affected the small driver and the full Acorn build. The timings
above cover WasmGC only.
