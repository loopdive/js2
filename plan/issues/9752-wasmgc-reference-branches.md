---
id: 9752
title: "Predict WasmGC reference checks in optimized standalone programs"
status: in-review
sprint: current
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: medium
task_type: performance
area: ir
goal: performance
related: [7682, 8977, 9460, 9747]
---

## Implementation Plan

Use the final opcode stream and the existing branch metadata writer to
predict reference guards in standalone WasmGC. Keep trained profiles
and existing directions authoritative. Keep the linear rules and
compact policy separate. Check executable bytes, results, full Acorn
latency, native code and transfer to other programs before adoption.

## Results

The standalone compiler now supplies predictions for reference tests
and conditional jumps on field flags. The existing linear policy scaled
poorly to WasmGC in the [earlier study](8977-static-branch-hints.md).
On a named O3 build, applying the linear rules alone saved 0.44% wall
time with a 0.45% copy offset. The reference rules saved 4.30% in a
separate six-group run. No program names or profile inputs enter
the rule. The decoder, branch ordering, encoder and existing hint
precedence are shared. Prior hints are now indexed by offset once per
function, replacing repeated searches. A matching profile takes priority.
Compact builds omit these hints.

### Untrained standalone, O3

Build the program from scripts/lib/acorn-benchmark.mjs with
compilePreparedBenchmark and target standalone, optimizeLevel 3.
Use stock Node 26.15.1 on ARM64 for all timing lanes. Read Acorn
8.16.0 once and pass it to the module at runtime. Time only
parseSource, checking 422 statements on each call. Use the paired
dogfood driver with automatic start and parseSource in place of
explicit initialization and parseSelf for these standalone builds.
Six fresh groups, reversing order in alternate groups, 84 warmups
and 45 rotating blocks of two full parses per lane. Each build has
a second, byte-identical lane. The table shows medians of block
means and the median of within-group paired median ratios.

| Build | Wall ms | Thread CPU ms | Wall / V8 | Module bytes |
| --- | ---: | ---: | ---: | ---: |
| Stock V8 | 3.449 | 3.448 | 1 | |
| Main | 8.005 | 7.993 | 2.389 | 1,602,390 |
| With reference predictions | 7.602 | 7.593 | 2.265 | 1,653,842 |

Averaging both copies per block, paired wall time fell 5.34%
(range 2.57 to 5.55%, 6/6 wins) and thread CPU fell 5.32%.
Copy versus first lane changed wall time by −1.33% for main and
about −0.25% for the new build. The optimized binary minus the
branch section matched main byte for byte. Dynamic Wasm operations
are unchanged. Warm TurboFan instruction bytes changed from 9,976
to 9,952 in nextToken, 9,260 to 9,240 in next, 19,104 to 19,136
in parseSubscript and stayed at 560 in finishNode. Static call
counts stayed the same in these functions.

### Transfer and correctness

Separately applied the same rule to the scanner PR's O3 builds.
The website driver gained 5.70% wall time. For the speed guard
programs, rotate the original, its duplicate, this rule and a
variant skipping functions with fewer than eight predictions.
Use six fresh groups with 16 blocks after warming and calibrating
to at least 12 ms per call. Each cell is the median of paired group
medians against the unchanged build. Positive means slower.

| Program | Wall change | Thread CPU change | Copy CPU change |
| --- | ---: | ---: | ---: |
| Acorn WasmGC | −5.25% | −5.21% | +0.11% |
| Navier-Stokes | −0.05% | −0.13% | +0.15% |
| Richards | −0.78% | −0.55% | +0.33% |
| DeltaBlue | +0.35% | +0.25% | −0.21% |
| RayTrace | +0.60% | +0.21% | −0.37% |
| Splay | +0.45% | +0.71% | −0.82% |

Skipping small groups saved only 1.81% on the second Acorn driver.
Keep the simpler rule. These are local results on one engine and
machine. The additional bytes still cost space on engines ignoring
the section. No speedup is claimed for a trained build.

The separate corpus entry points matched all 23 ASTs, 41,890 tokens
including EOF, two APIs and three runtime source replacements before
and after O3. The mutation driver passed 522/522 both ways. Typecheck
and 100 focused tests passed. Full Test262 remains for CI.
