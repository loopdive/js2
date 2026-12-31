---
id: 9891
title: "Follow RegExp branches without reloading the same input unit"
status: done
completed: 2026-12-27
created: 2026-12-27
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: runtime
language_feature: regexp
goal: npm-library-support
related: [8988, 9745, 9790, 9793, 9813]
---

# Follow RegExp branches without reloading the same input unit

On 19559ff71f13a the dynamic marked 18.0.2 workload on Prepared Linear
spent 59.07% of 5,265 CPU samples in __regex_run. In a separate trace of
110 documents, 76,140 of 240,160 dispatches were SPLIT and 18,400 were
JMP. Both leave the input position unchanged. All 25 streams already
exist in the initial data of the optimized module. The three most
frequent correspond to inline.text, block.lheading and block.paragraph.
Counts describe interpreter work and cannot predict elapsed time.

## Implementation Plan

- In src/runtime/wasmgc/values/regexp-vm-bodies.ts handle control flow
  before reading input. Compare a branch loop with consuming a single
  unit at the head of a choice. Reuse the pending choice and stack, and
  preserve program order, charges, direction, captures and linear handoff.
- Keep the old emitter byte stable. No new instructions in the bytecode
  format, preprocessing of the subject or per-package decisions.
- Quality criterion: one definition of each branch effect and one source
  of the step budget. Remove redundant opcode checks from the normal path.
- Compare exact captures with Node across both directions and both
  linkage modes. Validate the complete dynamic marked output. Measure
  both backends paired with main, V8 and direct Wasm, and report size
  and first invocation separately. Run focused test262 and VM suites.

## Implementation

[PR #9579](https://github.com/loopdive/js2/pull/9579) already tests a
leading CHAR, ANY or CLASS in the same step of the dispatch loop as a
SPLIT. A successful test saves the pre-test position and a miss leaves
any older choice intact. Both instructions count toward the budget.

This change builds on that implementation. The Prepared matcher now
handles JMP and SPLIT before fetching the input unit. A jump or an
ineligible choice needs no subject read. A fused choice reads exactly
once, including in lookbehind. The ordinary CHAR, ANY and CLASS paths
keep the predecessor's bypass of the capture spill check. The ordinary
unit arms share their success and failure handling. The legacy path
keeps its original instruction order. The two runtime files together
shrink by seven lines relative to #9579.

## Validation

- 80 tests across eight focused suites passed. Six budget cases reach
  exactly 1,373,200 steps, then exceed the limit by one. The tests also
  distinguish dotAll by the winning capture and exercise stack growth.
- 184 selected standalone IR test262 tests passed without skips.
- 12,768 comparisons of exact capture indices against Node passed.
  Another 65,824 comparisons checked match position, lastIndex and
  selected captures across both backends and both RegExp linkage modes.
- All eleven dynamic marked HTML outputs matched Node on each backend.
  With the wrong seed none matched, as expected.
- Direct Wasm stayed byte-identical (SHA-256 prefix 9908e06cadb32342).

## Measurement

2026-12-27, Node 25.9.0, marked 18.0.2, dynamic npm-compat driver, O4
with static linkage. Main was 19559ff71f13a and #9579 was b0844fd822c84.
Two processes reversed the order of IR modules. Each rotated the timing
order, discarded four warm-up groups and measured eight groups of four
batches of 440 documents per backend. Times are medians in microseconds
per document. The last two columns compare paired batches against #9579.

| Backend | Main | #9579 | #9891 alone | Combined | V8 | Direct Wasm | Saved over #9579 | Faster pairs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| WasmGC | 21.007 | 18.258 | 17.899 | 16.965 | 2.463 | 421.749 | 7.19% | 52/64 |
| Linear | 23.301 | 19.781 | 19.624 | 18.729 | 2.449 | 457.548 | 5.09% | 63/64 |

The two orders saved 7.73% and 6.51% over #9579 on WasmGC, 6.43% and
3.55% on Linear. The combined savings against main were 19.38% and
19.40%. The two branches share work, so their gains do not add.
WasmGC reached 0.145× V8 and Linear 0.131×. Median empty harness
calls per batch took 1.95 → 2.35 µs and 2.44 → 2.73 µs, respectively.
The modules grew by 56 and 79 bytes over #9579.

| Backend | Compiler s | O4 s | Wasm compile ms | Init ms | First document ms | Bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| WasmGC #9579 | 7.12 | 1.41 | 1.85 | 2.68 | 15.06 | 1,032,839 |
| WasmGC combined | 7.15 | 1.33 | 1.76 | 2.52 | 15.44 | 1,032,895 |
| Linear #9579 | 6.68 | 1.47 | 1.12 | 0.51 | 10.79 | 1,385,178 |
| Linear combined | 6.68 | 1.45 | 1.16 | 0.51 | 10.41 | 1,385,257 |
| Direct Wasm | 5.43 with O4 | included | 3.48 | 29.42 | 23.31 | 1,243,081 |
| Native JS | — | — | — | — | 5.38 | — |

Cold times come from twelve fresh processes per variant after reading
the module or importing the package, after the test suites finished.
A run under concurrent test load gave higher first-document times
on both backends with the change. There is no consistent cold win.
Compiler times are single builds under changing load. The reviewed
code reproduced both measured binaries byte for byte (WasmGC SHA-256
prefix f4e6f8a843bf1119 and Linear 16f41d819b9bf624). The O4 driver
omitted the unsupported Binaryen flatten pass for try_table.
