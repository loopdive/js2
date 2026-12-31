---
id: 10135
title: Reject impossible starts in dynamically compiled standalone regular expressions
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: high
sprint: current
feasibility: medium
reasoning_effort: high
task_type: performance
area: runtime
goal: npm-library-support
related: [7721]
---

## Reproduction

On 355fd64f3f the dynamic lodash-es words and kebabCase benchmark spends
1,352 of 1,616 profile samples in the regular expression VM and its search
loop. The same operation without profiling takes 12.229 microseconds in
standalone O4 and 0.668 microseconds in Node 25.9.0. The return value is 54.

## Implementation Plan

Use the runtime pattern compiler in src/runtime/wasmgc/values/regexp-pattern-compiler/emit.ts
to compute a bounded set of impossible ASCII starts when all first
consuming instructions permit it. Record the optional hint in the unused
operand of the initial save instruction in src/runtime/contracts/regexp-bytecode.ts.
Share the existing scan in src/runtime/wasmgc/values/regexp-search-body.ts.
Leave unsupported paths, uncertain folds, non-ASCII input, empty matches,
lookarounds and sticky semantics to the full matcher whenever the hint
does not suffice. Keep the bytecode format compatible.

Verify the generated matcher against Node in tests/issue-10135-regexp-start-filter.test.ts,
including branching, zero-width paths, mutations of lastIndex, and class
and fold boundaries. Repeat the original paired O4 workload. Require matching
output, a repeatable runtime benefit and a separate accounting of binary size.
Do not grow the search loop with a second implementation of pattern matching.

## Verification

The bounded walk reuses the expired node array after all assertions are
emitted. The start scan shares skipUntil and recycles the alternative
counter. There is no new VM opcode or allocation.

On Node 25.9.0, 15 targeted tests pass across the 10135, 9728, 9781 and
10038 suites, including both Wasm backends, sticky lastIndex and a
lookahead that must exhaust the step budget. A separate differential
sweep recorded 23,540 agreements with Node. The same 72 cases were refused
on both builds. None is counted as a pass.

In 18 interleaved pairs of the dynamic lodash-es benchmark (7,700 operations
per batch), the 355fd64f3f baseline and the filtered module took 12.996
and 6.584 microseconds per operation. Median paired change was -49.18%
and all 18 pairs improved. Each batch returned 416500. O4 size changed
from 232,678 to 233,304 bytes. The filtered module produced again on
c6ae3daf has SHA-256 4e947d14ff2eae58f9a45d4968a0e74dd3b5fb57822d1fb378e0a0e7b7aebc0b,
identical to the paired candidate. The regular nine-round workers on that
base measured dynamic 5.674 vs 0.668 microseconds for Node (0.117x),
static 1.232 vs 0.361 (0.295x). The comparisons ran under concurrent
load. Timings refer to the unchanged operation only.
