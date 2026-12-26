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
related: [8988, 9745, 9790, 9793]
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

The Prepared loop now follows JMP and SPLIT before fetching a code
unit. On a SPLIT it tests a leading CHAR, ANY or CLASS when another
step remains. On failure it jumps to the second path without disturbing
any earlier choice. On success it saves the position from before the
test, including in lookbehind. Other instructions use the normal path.
The loop still charges both operations and performs the usual budget
handoff. The pending choice still spills before a possible capture write.

A table replaces the nested dispatch tree. The old emitter keeps the
same order. Both paths use the same predicates and the same code to
advance or fail. The two runtime files shrink by 175 lines together.

In the same 110-document Linear trace as above the dispatcher ran
193,210 times instead of 240,160. The checksum stayed at 8,260. The
counters were in separate diagnostic modules.

## Validation

- 77 tests across eight focused suites passed. The budget tests reach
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

Node 25.9.0, marked 18.0.2, dynamic npm-compat driver, O4 with static
linkage. Two processes reverse the order of IR modules. Each rotates
the timing order, discards four warm-up groups and measures eight
groups of four batches of 440 documents per backend. Times are medians
in microseconds per document. Savings use paired times within batches.

| Backend | Main | Early branches only | Combined | Saved | Faster pairs | V8 | Direct Wasm |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| WasmGC | 21.009 | 18.889 | 17.803 | 15.45% | 60/64 | 2.477 | 443.614 |
| Linear | 23.222 | 21.363 | 19.640 | 15.36% | 64/64 | 2.470 | 454.413 |

The two orders saved 15.45% and 15.45% for WasmGC, 16.95% and
14.00% for Linear. Empty calls per batch took 2.77 → 2.72 µs and
2.87 → 3.09 µs respectively. The faster backend reached 0.139× V8
on this short Markdown workload. The separate results below include
a module size increase of 344 and 522 bytes respectively.

| Backend | Compiler s | O4 s | Wasm compile ms | Init ms | First document ms | Bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| WasmGC base | 8.50 | 1.45 | 1.67 | 2.27 | 12.90 | 1,032,551 |
| WasmGC change | 7.09 | 1.33 | 1.61 | 2.29 | 13.03 | 1,032,895 |
| Linear base | 6.92 | 1.66 | 0.99 | 0.46 | 9.57 | 1,384,735 |
| Linear change | 6.80 | 1.45 | 1.05 | 0.46 | 9.55 | 1,385,257 |
| Direct Wasm | 5.43 with O4 | included | 3.21 | 24.94 | 19.52 | 1,243,081 |
| Native JS | — | — | — | — | 5.07 | — |

Cold times come from twelve fresh processes per variant after reading
the module or importing the package. Compiler times are individual
builds under changing load. The reviewed code reproduced both measured
binaries byte for byte (WasmGC 54a7951d9c68a8a3, Linear 92466204f57135e1).
The regular O4 driver omitted the unsupported Binaryen flatten pass
for try_table. There is no evidence for a cold-start improvement.
