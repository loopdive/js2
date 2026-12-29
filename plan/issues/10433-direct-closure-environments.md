---
id: 10433
title: Share the environment of local functions whose only use is a direct call
status: done
sprint: current
created: 2026-12-29
updated: 2026-12-29
completed: 2026-12-29
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: hard
task_type: performance
area: compiler
goal: npm-library-support
related: [9360, 9945, 10402]
---

## Problem

The TypeScript 5.9.3 dynamic npm workload constructs a new type checker
on every transpileModule invocation. On the recorded standalone artifact
`fbd6f9457377`, a checker creates 1,984 local declarations before executing
its first source statement. Entry counters over all 2,056 variants reached
80 declarations in 143 calls. These counts guide the investigation only.
An uncalled function may still escape or be observed.

## Implementation Plan

- Inspect the actual instructions before closure lowering and measure the
  cost of constructing local call environments. In the Prepared IR program,
  track each declaration's cell through capture fields to all its readers.
  Require a unique initializer and prove that every use is a direct call
  of the same target. Reject writes, observable identity and unknown uses.
- Keep the proof in `src/ir/passes/closure-uses.ts` and the rewrite in
  `src/ir/passes/direct-environments.ts`. After the local passes in
  `src/ir/prepared-program/program-middleend-ir.ts`, group compatible
  private functions only when they retain each other or capture the very
  same values. Keep a fresh environment per invocation. Public functions
  must retain their identities, metadata and original callable layouts.
- Reuse the packed use index, lifted signature checks, strongly connected
  components, allocation-aware dead code removal and final validation.
  Require one predicate for the hidden argument of calls and metadata
  initialization. Check the emitted code for one environment and four
  distinct direct targets in a recursive family. Neither backend should
  need its own copy of this analysis.
- Verify recursive calls, sibling calls, different activations, captured
  writes, value and callback escapes, reassignment, argument order and
  function identity. Compare emitted code and warm execution with the
  original, with Node and with Bun's compiled executable. Validate the
  full outputs independently of the timed checksums. Track startup and
  artifact size separately. No package name or input in compiler decisions.

## Result

The standalone pass runs after local optimization. One immutable cell and
one environment suffice for a compatible group. A public member of a cycle
keeps its own object. Grouping by shared lifetime prevents a long-lived
function from retaining fields of an otherwise short-lived sibling. Each
group accepts up to 128 original capture fields. Calls still name their
original units. Every activation gets fresh state.

Both backends run the same tests against JS. Two structural tests execute
the exact module whose text they inspect. One checks four direct targets in
a cycle with one environment. The other checks unrelated callees capturing
the same binding. The test helper now shares the normal compilation and
instantiation path with these checks and scans one buffer for its byte
assertions. The analysis shares the target lookup with known callers.

## TypeScript 5.9.3 experiment, 2026-12-29 UTC

The npm standalone dynamic workload calls `transpileModule` on a short
ESNext module and varies the input comment at runtime. It does not measure
a project type check. Both sides used `356114aaa116` plus the npm patches
from [10185](https://github.com/loopdive/js2/pull/10185),
[10216](https://github.com/loopdive/js2/pull/10216),
[10217](https://github.com/loopdive/js2/pull/10217) and
[10218](https://github.com/loopdive/js2/pull/10218). They landed before
the branch was advanced to `0df847d88825`. The timing run predates the
review checks for malformed IR. Replaying all 3,483 recorded checker
functions through the reviewed and measured passes gave identical IR.
The 128-function stress case also produced byte-identical O1 after review.

| Metric | Control | Shared environments |
| --- | ---: | ---: |
| Checker entry closure creations | 2,079 | 1,454 |
| Checker entry reference cells | 2,261 | 1,636 |
| Checker capture fields | 13,686 | 12,328 |
| Raw module bytes | 66,394,318 | 64,638,135 |
| O1 bytes | 55,871,894 | 54,182,760 |
| Prepared compile, seconds | 2,047.28 | 1,426.00 |
| Wasm optimization, seconds | 63.43 | 42.28 |

The control exhausted the runner's optimization window. Its original
report measured O0. The comparison used the repository's optimizer on the
saved raw image in a separate invocation, verifying O1 and the input and
output hashes. The control recorded IR snapshots, the candidate counted
operations, and the processes overlapped other work. Compile times are
diagnostics only. Neither module has any host imports.

### Correctness

Both original O1 modules matched all 156 checksum batches. Diagnostic
copies exposed the generated text before the length read. All 858 UTF-16
comparisons over 143 distinct inputs agreed with Node. The inputs exercised
one of two loop variants. The benchmark used unmodified modules.

| Artifact | SHA-256 |
| --- | --- |
| Control O1 | `eb9471e2a31ee9caed83374c0ae6b1dc4fb9278946140622b8daf713eec7f084` |
| Candidate O1 | `18e85c9cda5d82e843e3872b3941f6fd86e94b3b649ac315e38be4d19c74b6b0` |
| Text outputs | `65c18d719b523c30ec0a4e4b98e5fc8c68830b70a193e435425f50dd7c0e04e3` |

### Timing

For the isolated comparison, two fresh Node processes loaded both O1
images in opposite orders. We alternated the first module after every batch of
100 calls with the same seed on both sides. After 120 warm-up batches per
module, we measured 160 batches per module and process. The median paired time
fell 4.16% across 40 blocks of eight batches. The change won 34 blocks,
with reductions of 4.62% and 3.83% in the two process medians.

A second series rotated all seven variants through seven fresh-process
groups. Each warmed up for 80 batches and measured 60 batches of 100 calls
at seed −1735 plus the batch index. Cold measurements used three separate
processes per variant. Times are medians. Startup remainder includes
process creation, I/O, harness and exit. It was calculated per process.
Column medians need not sum to the median total.

| Variant | Warm µs/call | Compile Wasm ms | Instantiate ms | Init or load ms | First call ms | Remainder ms | Cold total ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Node 25.9.0 | 155.20 | — | — | 125.83 | 18.54 | 34.99 | 179.37 |
| Bun 1.5.0 JIT | 76.87 | — | — | 164.67 | 22.44 | 24.68 | 210.99 |
| Bun 1.5.0 AOT | 35.79 | — | — | 3.97 | 1.02 | 15.30 | 20.29 |
| Control O0 | 445.60 | 56.09 | 82.65 | 0.002 | 215.23 | 98.25 | 445.95 |
| Candidate O0 | 334.98 | 53.00 | 82.92 | 0.001 | 270.71 | 91.28 | 491.54 |
| Control O1 | 328.27 | 58.56 | 77.23 | 0.001 | 173.92 | 79.25 | 376.48 |
| Candidate O1 | 257.46 | 54.33 | 83.03 | 0.001 | 148.53 | 88.78 | 374.67 |

The O1 candidate reached 0.53× Node/V8 and 0.13× Bun AOT by median
within-group speed ratio. The machine load varied from 7.0 to 14.6.
The candidate was faster in six of seven O1 groups. Use the same-process estimate
above for attribution. Cold O0 regressed in this small sample. Cold O1
was close. Further work is needed to reach either speed target.

## Verification

- 320 tests across eight focused suites passed in separate batches on `becc07b8151b` with these changes. An earlier combined run hit a Vitest reporting timeout.
- After review on `0df847d88825`, 21 selected Test262 cases passed on WasmGC and the same 21 passed on linear memory. Each verdict used the IR compiler. These checks cover closures, nested declarations and temporal dead zones. The queue runs the edition gate.
- Type checking, lint, formatting and the IR layering check passed locally.
