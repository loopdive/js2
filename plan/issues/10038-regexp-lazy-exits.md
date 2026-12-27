---
id: 10038
title: "Scan through impossible literal exits in lazy RegExp repetitions"
status: done
completed: 2026-12-27
updated: 2026-12-27
created: 2026-12-27
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: runtime
language_feature: regexp
goal: npm-library-support
related: [9736, 9891, 9901]
---

# Scan through impossible literal exits in lazy RegExp repetitions

On 94e41e06677ce2, two profiles of the exact O4 WasmGC marked 18.0.2
module place 14,084 of 25,866 samples in the RegExp interpreter. Node
25.9.0 emits repeated bytecode loads and stack traffic where the V8
RegExp engine can test input directly. One frequent example is the
lazy repetition of alternatives before a line delimiter. On a run of
ordinary letters the delimiter test fails at every intermediate offset.

## Implementation Plan

- Extend the Prepared scan in src/runtime/wasmgc/values/regexp-vm-bodies.ts to follow a jump
  through a lazy back edge when a literal rules out taking its exit.
  Keep every alternative position in the existing compressed range.
  During backtracking, use the same test to skip impossible positions.
  Use separate local state in src/runtime/wasmgc/values/regexp-vm-arms.ts only for Prepared.
- A capture save immediately before a failed character test cannot be
  observed. Stop before a possible exit or partial step budget and
  continue with ordinary dispatch. Preserve lookbehind and slice offsets.
- Test dynamically built patterns, captures, backtracking, both directions
  and step boundaries in tests/issue-10038-regexp-lazy-exits.test.ts.
- Compare complete Markdown results and paired warm runs on WasmGC and
  Linear with native JS and direct Wasm. Keep only a measured improvement.

## Implementation and evidence

The Prepared VM now keeps the lazy back edge in the unit loop when a
literal cannot start the exit. It leaves the original jump available
before a possible match or an incomplete cycle. The same test advances
through restored positions, leaving the last one to normal dispatch.
A preceding capture save is skipped only when failure would undo it.
The legacy emitter retains its locals and instructions.

On ARM64 the old WasmGC interpreter loaded three words for each normal
dispatch. Native V8 in the block heading rule used a two-byte masked
test before choosing the lazy exit. The new scan applies to any matching
bytecode shape. It knows neither the source pattern nor the npm package.
The TurboFan instruction size of __regex_run rose from 16,552 to 17,736
bytes. Two profiles per WasmGC version put 14,084/25,866 samples in that
function before and 15,130/31,756 after. These are sample proportions.

For eleven changing documents, instrumented copies of the O4 WasmGC
modules returned 826 in both cases. The original and named builds had
identical non-custom sections. The probes ran separately from timings.

| Per eleven documents | Base | Candidate |
| --- | ---: | ---: |
| VM entries including assertions | 1,167 | 1,167 |
| Main loop visits | 17,073 | 13,679 |
| Frame pushes including reuse | 1,509 | 1,013 |
| Protected capture copies | 297 | 297 |
| Charged VM steps | 25,316 | 25,316 |

The difference is four dispatches for each of 496 six-step lazy cycles
plus 859 CHAR and 551 SAVE CHAR misses on restoration.

## Correctness

- 123/123 tests across twelve focused Vitest files,
  including both backends, engine linkage and exact budget controls.
- 184/184 selected RegExp Test262 files passed on standalone WasmGC with
  the Prepared IR path verified for every file. Pin b363f29d3c43.
- 28,980 comparisons with native JS for 210 generated patterns on 23
  inputs at three starting positions with and without sticky matching.
  Checked slice-relative indices including absent captures.
- Separate O4 HTML drivers for both Prepared targets matched the complete
  strings for all eleven inputs and rejected all eleven changed seeds.

## End-to-end results

Node 25.9.0, ARM64. Pinned marked 18.0.2, npm compatibility drivers,
seed 4381, standalone O4. The optimizer omitted the unsupported flatten
pass on try_table. Two processes in opposite orders, 16 warmup batches
per process and 64 measured batches of 440 documents, order rotated.
Every dynamic batch returned 33,040 and every static batch 20,240.
Column medians are independent. Relative speed uses the median of paired
V8 time divided by engine time. Empty measures one zero-iteration call per
batch. It is not subtracted.

| Driver | Engine | Warm µs/doc | × V8 | Empty µs/batch | Bytes |
| --- | --- | ---: | ---: | ---: | ---: |
| Dynamic | V8 | 2.772 | 1 | 0.833 | — |
| Dynamic | WasmGC base | 21.100 | 0.1500 | 2.333 | 899,108 |
| Dynamic | WasmGC change | 17.091 | 0.1665 | 2.542 | 899,397 |
| Dynamic | Linear base | 19.644 | 0.1409 | 3.271 | 1,231,415 |
| Dynamic | Linear change | 18.533 | 0.1445 | 3.208 | 1,231,994 |
| Dynamic | Old direct | 610.579 | 0.0057 | 2.083 | 1,243,081 |
| Static | V8 | 1.531 | 1 | 0.770 | — |
| Static | WasmGC base | 11.827 | 0.1529 | 2.583 | 898,903 |
| Static | WasmGC change | 10.322 | 0.1596 | 2.354 | 899,192 |
| Static | Linear base | 11.630 | 0.1330 | 2.980 | 1,231,151 |
| Static | Linear change | 11.698 | 0.1292 | 3.062 | 1,231,730 |
| Static | Old direct | 384.169 | 0.0048 | 1.854 | 1,241,920 |

Paired time saved relative to the same backend. The group statistic
takes the median of four paired savings per group and then the median
of sixteen groups. The 95% bootstrap intervals resample eight whole
groups per order. One process per order leaves variation between runs
outside these intervals.

| Driver | Backend | Faster batches | Batch median | Group median | 95% interval |
| --- | --- | ---: | ---: | ---: | ---: |
| Dynamic | WasmGC | 48/64 | 10.09% | 8.82% | 5.83 to 17.02% |
| Dynamic | Linear | 48/64 | 5.24% | 5.68% | 3.85 to 6.39% |
| Static | WasmGC | 35/64 | 4.95% | 2.86% | −9.63 to 9.70% |
| Static | Linear | 34/64 | 2.09% | 1.85% | −1.12 to 7.29% |

Only the dynamic speedup held in both orders. The static effect was
inconclusive. Module size increased 289 bytes on WasmGC and 579 on
Linear. Both are still substantially slower than V8.

## Dynamic build and startup

The four Prepared binaries from serial builds were byte-identical to
those measured. Compiler and optimizer times below are single serial
builds. Direct includes O4. The first call is a single document in each
of eight fresh Node processes per engine after import or instantiation.
The V8 oracle was not run before that call. Residual time includes
process start, loading and verifying inputs, imports, harness and exit.
Medians are independent. There is no general cold-start claim.

| Engine | Compiler s | O4 s | Wasm compile ms | Init ms | First ms | Residual ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| V8 | — | — | — | — | 5.734 | 41.069 |
| WasmGC base | 9.783 | 1.613 | 1.869 | 3.210 | 19.671 | 203.234 |
| WasmGC change | 7.600 | 1.574 | 1.913 | 3.053 | 20.594 | 147.061 |
| Linear base | 8.368 | 1.890 | 1.412 | 0.681 | 13.873 | 128.438 |
| Linear change | 8.519 | 1.842 | 1.271 | 0.753 | 11.678 | 133.246 |
| Old direct | 5.595 | included | 4.217 | 37.812 | 28.332 | 272.378 |

The WasmGC SHA-256 prefixes for the dynamic baseline and change are
7b3ffe88250b and 597ea34b1bae. The corresponding Linear prefixes are
79cfc2005746 and a03b3fa844f6. This is local evidence and does not
replace a compatibility report from the measurement workflow.
