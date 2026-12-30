---
id: 10583
title: Reuse capture and first-unit proofs across nested RegExp assertions
status: done
completed: 2026-12-30
sprint: current
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: runtime
goal: performance
related: [10355, 10576]
---

## Reproduction

The runtimes.js.org marked workload runs 40 rounds twice. In a separate counting copy of
the linear module ab0dc2f5da21, one dynamic lookahead took 1,423,200 of 2,058,560 recursive
matcher entries. Its two nested lookbehinds each test one unit and preserve all captures.
The compiler emitted their proofs too late to use them in the outer assertion.

## Implementation Plan

In `regexp-pattern-compiler/emit.ts`, use `defineDrain` to prove nested assertions
before their parents in `markReadOnly`. Extend the bounded alternative traversal
in `regexp-alternative-starts.ts` to cover a second pending choice. Keep the existing capture and progress guards.
A bounded first-unit scan may step over one-unit assertions and track a nested alternative.
Reject unknowns and budget exhaustion. Check live captures, negative assertions, end positions,
character classes and nested alternatives in both memory representations. Use the same
two-call marked bundle for the separate performance evaluation.

## Implementation and checks

The FIFO queue still emits the bodies in their original order. The proof pass walks the
queue backwards, using the next body's entry as the current body's upper bound. A nested
lookaround contributes to a read-only proof only if its own proof succeeded. The common
first-unit walker steps over a single CHAR, ANY or CLASS followed by MATCH. For a forward
lookahead it keeps one more pending alternative. Unknown arms, budget exhaustion and deeper
pending choices cancel the filter. End positions still run the matcher.

On the counted baseline, 881,200 of the 1,423,200 entries to this assertion had an input
unit excluded by the new mask. This projects one site's opportunity from the old build.
The measurements below check that prediction on a fresh pair of builds.

Node 25.7.0, single-worker Vitest, 20/20 passed across #10135, #10251, #10315, #10355
and #10583. The new tests cover nested captures and rollback in WasmGC and linear memory,
execution budget exhaustion and a counter check in the generated Wasm. In the two-call
test the matcher runs three times including one recursive entry with zero capture slots.
TS7 type check and Biome lint passed.

## Whole-program counter method

Build the unmodified marked bundle for WASI with the shared IR, linear and native outputs
and optimization level 3 on 176baa2ebc. In separate in-memory copies of the final linear
modules, prepend i32 global increments to function 422 (body 418, four imports), the
recursive RegExp VM. Count every entry, entries where parameter 8 (entry PC) is nonzero,
and the subset with nonzero parameter 2 (capture slots). Count entry PC 60 separately
for the hot assertion. These indices are specific to this build pair. Run each module
under Node 25.7.0 and verify both result lines. Do not time the instrumented copies.

Both modules returned 81910 1656209508 twice. Totals for two 40-round runs per module

| Counter | Main | With #10583 | Change |
| --- | ---: | ---: | ---: |
| All matcher entries | 4,324,160 | 3,404,560 | -21.27% |
| Recursive assertion entries | 2,058,560 | 1,138,960 | -44.67% |
| Recursive entries with capture slots | 1,663,200 | 124,800 | -92.50% |
| Hot assertion at PC 60 | 1,423,200 | 542,000 | -61.92% |
| Original linear module bytes | 4,405,981 | 4,406,356 | +375 bytes |

SHA-256 of the original linear modules

- Main `6933deccf6b6959c2b52740c59c6808735ad341be1da96bc5db3e72d35d1f85d`
- With #10583 `b1c59ee71d9110bc9387f61ddcec37409170382191c50e5be66c8103542798f5`

The hot site avoided exactly the projected 881,200 entries. The whole program avoided
919,600 recursive entries, leaving 2,265,600 outer matcher entries in both builds.

## Warm timing

The uninstrumented builds from the same revision use shared IR for the three outputs.
Each time is the wall time in ms for the second 40-round block. The table shows
medians with median absolute deviation and the median of within-pair ratios.
The native and Wasm runs had separate Bun 1.5 AOT controls. Concurrent builds
and large dispersion make the comparisons tentative.

| Output | Main | With #10583 | Paired change | Faster pairs | Bun AOT |
| --- | ---: | ---: | ---: | ---: | ---: |
| Native | 523 ± 20 | 477 ± 8 | −9.3% | 5/6 | 103.5 ± 5 |
| WasmGC | 660.5 ± 19 | 671 ± 55 | +2.4% | 2/4 | 104 ± 4 |
| Linear | 632.5 ± 11.5 | 738.5 ± 157 | +1.9% | 2/4 | 104 ± 4 |

The native result suggests a gain. Neither Wasm series demonstrates one. All three
remain slower than Bun AOT. The comparison measures elapsed time only.
