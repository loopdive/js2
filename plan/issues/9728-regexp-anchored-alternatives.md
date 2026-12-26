---
id: 9728
title: "Stop searching at later positions when every RegExp alternative starts at zero"
status: done
completed: 2026-12-26
created: 2026-12-26
priority: high
feasibility: medium
reasoning_effort: high
task_type: performance
area: runtime
language_feature: regexp
goal: performance
related: [3673, 9140]
---

# Stop searching at later positions when every RegExp alternative starts at zero

On 2daf7ee29947 the marked dynamic npm operation took 47.30 µs in standalone WasmGC
and 2.45 µs on Node 25.9.0. In an instrumented copy, three programs with a
non-multiline start assertion on every alternative accounted for 245 of 609
VM entries per operation, including recursive entries in the total.

## Implementation Plan

In src/runtime/wasmgc/values/regexp-search-body.ts extend detectLeadingOp to follow
the right-hand chain of SPLIT instructions when each left branch starts with a
non-multiline BOL. Only set the single-position flag if the final branch also
starts that way. Keep the existing first-character filter tied to the original
head. Bound the analysis. Keep the VM attempt and all capture semantics intact.

Test both targets against Node for mixed, multiline, sticky and global patterns,
captures, empty matches and dynamic patterns. Verify fewer attempts and the same
output on the marked workload, and compare warm times and module sizes.

## Results on 2026-12-26

The scan now checks up to 16 heads. It follows the bytecode's branch targets
without rewriting the expression or changing capture order. It retains the
original search for mixed branches, multiline assertions and unresolved heads.
The existing loop builders replace the manual loop and the repeated word loads
share one emitter. The modified file shrank by ten lines.

Measured from 2daf7ee29947 on arm64 with Node 25.9.0, marked 18.0.2 and
the npm dynamic driver, seed 4381, standalone Prepared WasmGC at O4 with names.
In 16 alternating pairs of 2,400 calls the warm medians were 45.37 µs before
and 35.91 µs after, against 2.34 µs native. Median paired time fell 20.6%,
with all 16 pairs faster. Module size grew from 1,175,659 to 1,175,772 bytes.
The new build reaches 0.065× V8 on this operation.

Separate instrumented copies counted 609 to 380 VM entries and 5,245 to
3,641 bytecode instructions on the first input. A separate driver compared
complete HTML with Node on all 11 inputs on both backends. All matched,
and changing the seed caused all 11 comparisons to fail on each backend.

All 59 tests across five focused suites passed. All 61 selected Test262 files
(S15.10.2.3 and S15.10.2.6) passed on standalone IR with verified execution
paths and no skips. This was a subset, not a full edition run.
