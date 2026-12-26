---
id: 9797
title: "Reuse Prepared value definitions across range and signed zero analysis"
status: in-review
sprint: current
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: high
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [9277, 9459, 9791, 7682]
---

## Implementation Plan

Measure how often the internal passes collect the same SSA definitions on
unchanged function bodies. Let value-ranges.ts own the evaluation-order
index, keyed by function identity. Reuse it for zero-signs.ts. Keep state
instructions separate from block definitions. Keep the range and sign
fixpoints local to the current program and its callers. Avoid retaining
intermediate range solutions. Preserve dependency order on nested buffers
and the handling of rewritten functions and suspended computations.

Acceptance requires fewer full body scans with one definition collector,
a fresh index after an IR rewrite, signed zero tests and unchanged Acorn
output. Check compilation separately from parser time and compare the
raw, optimized and externally profiled modules to the parent.
## Results

The ordinary IR passes reuse the evaluation-order definition map while
the function object stays the same. In validation mode a fresh walk checks
keys, order and instruction identity. A rewrite or clone has a separate
entry. Caller-dependent facts, value ranges and sign propagation stay local
to each analysis. Suspended functions with an async plan keep their state
definitions private. Collecting sign-sensitive operands while indexing
writes removes the second body walk and the repeated write classification.

A separate counter build compiling the standalone Prepared Acorn 8.16.0
program on ARM64 Node 26.15.1 produced the same raw module.

| Internal work before Wasm emission | Parent | Candidate |
| --- | ---: | ---: |
| Block definition maps built | 3,976 | 1,497 |
| Definitions entered in these maps | 978,987 | 530,382 |
| Repeat builds for the same body | 2,479 | 0 |
| Sign analysis body walks | 2,352 | 1,176 |

The candidate served 5,152 requests for the block definition map, including
the 1,176 requests from sign analysis. The counters exclude validation
rebuilds. They count visits in these analyses, not passes over the entire
pipeline. Worklist iterations still propagate new facts.

Three alternating fresh-process compilation pairs checked the raw output
byte for byte. Times in seconds, elapsed and thread CPU respectively.

| Pair | Parent | Candidate |
| --- | ---: | ---: |
| 1 | 10.76 / 10.53 | 10.67 / 10.57 |
| 2 | 14.78 / 13.03 | 10.41 / 10.28 |
| 3 | 14.06 / 13.09 | 13.90 / 12.99 |

The second pair is an outlier. There is no reliable compile-time speedup
estimate from this sample. The post-GC heap was 557–560 MB across both
variants. The weak keys allow obsolete bodies to be collected.

Raw (1,710,941 bytes), regular O3 (1,517,334 bytes) and profiled O3
(1,691,879 bytes) match the respective existing controls byte for byte.
Six alternating groups with 70 warmups and 26 paired blocks each used
the unchanged source loaded at runtime. PGO trained on esbuild and Axios.
The median of the paired group ratios and their range are shown separately
from the overall medians of block times.

| Full warm self-parse | Elapsed ms | Thread CPU ms | Paired vs V8 | Group range |
| --- | ---: | ---: | ---: | ---: |
| Stock V8 | 4.080 | 3.992 | 1.000 | 1.000–1.000 |
| Byte-identical control | 9.288 | 9.105 | 2.283 | 2.195–2.375 |
| Regular O3 | 9.287 | 9.073 | 2.285 | 2.217–2.323 |
| Existing external profile | 7.496 | 7.318 | 1.842 | 1.805–1.875 |

The paired difference between equal modules was +0.1% (groups from
−3.1% to +2.3%). There is no parser speedup from this change.

The corpus matched 23 ASTs, 41,890 tokens including EOF and two API
cases on raw and both O3 variants. A separate driver matched 522
mutation cases before and after regular O3. Typechecking passed.
The four new tests pass. The five existing suites have the same
120 passes and ten failures on both revisions. The failures concern
Binaryen GC type groups (four), a dynamic assignment (two), and
word conversion or function signatures (four).
