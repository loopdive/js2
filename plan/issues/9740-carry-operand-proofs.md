---
id: 9740
title: "Keep numeric character arguments scalar through string construction"
status: in-review
sprint: current
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [7682, 9731, 9471, 9044]
---

## Implementation Plan

Use existing Prepared IR number facts to select fixed scalar UTF-16 stores.
Keep the builtin identity check and the original arguments for replacements.
Forward plain carrier copies of a verified number box so the existing sinking
pass can place the box in the fallback. Preserve the unique initializer proof
for guarded method reads through lazy function lowering. Retain the live bag
check and leave every unproved read on the ordinary path.

Test numeric boundaries, replacement methods, lazy initialization and parser
mutations. Compare the regular Acorn parse with and without runtime input
transfer, keeping the driver and the input unchanged.

## Measurements

Acorn 8.16.0, regular Prepared Standalone WasmGC O3 on ARM64, Node 24.24.0.
The compiled parser takes source text at runtime. Both variants use the
unchanged website driver. No profile training. The 64-argument cutoff limits
code growth for fixed lists of known numbers. A general conversion still
gets at most two inline operands. Missing or mixed kinds use the usual
vector for larger lists.

A separate instrumented build counted 230,944 calls to the number boxing
helper from the input block export on main and zero with scalar operands.
Both parsed 422 top-level statements. The optimized Wasm retains all 32
boxes on the replacement path. TurboFan code for that export shrank from
17,392 to 7,280 bytes. The entire module grew from 1,595,342 to 1,596,526 bytes.

A separate experiment carried the eager method initializer through lazy
function lowering. Despite simpler scanner code the parser-only result did
not improve consistently. That change remains separate from this patch.

## Validation on the base including PR 9497

The four affected suites pass all 43 tests. The corpus matches Node before
and after O3 on all 23 ASTs, 41,890 tokens including EOF and both API cases.
All 522 mutation cases agree before and after O3.

The first five-process comparison on the base including PR 9496 measured
4.49% less paired wall time and 4.43% less thread CPU with input transfer.
The parser-only change was within control noise.

For the updated base, build acornProgram with compilePreparedBenchmark at
level 3 for standalone. Rotate four lanes across four fresh processes with
100 warmups per lane. Reverse order on alternate blocks. Each of the 48
blocks times two full parses per lane. The input transfer run calls
loadRuntimeInput inside each timed iteration. The other loads once.
Use the block median of paired ratios. The control is a byte copy of main.
Host load varied substantially, so compare lanes within blocks.

| Run | Lane | Wall ms (IQR) | Thread CPU ms | Paired wall vs V8 | Wall vs main | CPU vs main |
| --- | --- | --- | --- | --- | --- | --- |
| web | Stock V8 | 9.823 (8.844–10.602) | 9.732 | 1.000× | -69.48% | -69.47% |
| web | main | 31.811 (29.153–34.554) | 31.384 | 3.276× | +0.00% | +0.00% |
| web | Control | 32.255 (29.494–34.246) | 31.816 | 3.288× | +0.33% | +0.42% |
| web | PR | 30.683 (28.431–32.718) | 30.336 | 3.141× | -4.50% | -4.57% |
| parse | Stock V8 | 10.862 (10.071–11.725) | 10.561 | 1.000× | -65.92% | -65.80% |
| parse | main | 31.830 (29.586–34.534) | 31.234 | 2.934× | +0.00% | +0.00% |
| parse | Control | 32.337 (29.910–34.671) | 31.382 | 2.975× | +0.39% | +0.35% |
| parse | PR | 31.366 (29.289–34.320) | 30.834 | 2.893× | -0.59% | -0.99% |

All four groups with input transfer improved, by 2.46% to 7.04% in
paired wall time. Without transfer, two improved and two regressed.
The results support the input path change only. Separate fixed-width
checks at 2, 3, 7, 31, 32, 63, 64 and 65 arguments passed at levels 0
and 3 with negative, fractional, non-finite and surrogate code units.
