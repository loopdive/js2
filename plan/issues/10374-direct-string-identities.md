---
id: 10374
title: Reuse guarded string identity proofs in direct callers
status: done
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: high
reasoning_effort: medium
feasibility: medium
task_type: performance
area: compiler
goal: performance
related: [9569, 10112, 10366]
---

## Problem

The two-string clsx driver is still slower than Bun AOT. On the fixed
argument path, both arguments pass through a recursive conversion helper
and two general truth tests. The compiler proves that strings leave the
helper unchanged, yet callers still pay for a call and a number test.

## Implementation Plan

Use the proof from stringIdentities in src/ir/passes/guess-parameters.ts
to simplify ordinary direct calls. Share guard construction with entryOf
in function-versions.ts. Keep the existing call for all misses. Check the
generated IR for remaining conversions, calls and repeated truth tests.
Measure separately on scalar arguments and mixed inputs before selecting
the scope. Preserve the argument frame and all exceptional edges.

Exercise strings, empty inputs, recursion, numbers, objects and observable
effects in tests on WasmGC and linear. Compare the same native driver on
the parent, the change, Node 24 and Bun AOT. Require matching checksums,
a repeatable reduction on the string workload and control measurements
for numeric, array and mixed values.

Keep the proof and its guard together in string-identity.ts, replacing
the inline guard in entryOf. Give the scalar argument pass the proven
direct targets through the existing pipeline. Use the fixed argument
caller as a profitability hint and retain a guard on the actual value
inside the callee. Avoid another whole-program walk, earlier code growth
that would block scalar replacement, and any extra version per arity.
Verify the numeric and mixed controls against the original binaries.

## Budget check

The full typed driver exposed a fixed-arity candidate with valueCount
260, above the 192-value limit. This field is the next free SSA identifier
and can include holes after optimization. Try the cached irValueTypes
cardinality in copy-function.ts when the cheap upper bound exceeds the
budget. Keep the existing limits for length versions and fixed-arity
versions. Check both passes, a zero budget, a genuinely excessive live
population, and a sparse identifier space. Compare the length suite on
the unmodified parent to distinguish earlier failures.

## Range analysis

The budget alone retains duplicate loops for dynamic arguments. Compare
with a proof of the result range of IR_CLOSURE_ARGUMENTS_LENGTH in
program-ranges.ts. The standalone runtime computes the count in i32 and
widens the signed result to f64. Use INT32 without assuming a smaller
positive limit. Keep all calls and frame effects. Check the existing
string-length and argument cases and the machine code measurements.

## Variable inputs

The initial varying-input control had 5/20 wins over Bun. Measure a
separate candidate that tests non-empty strings at truth conversions
of scalar arguments selected by a conditional. Emit the intrinsic on
miss, reuse the guard builder and leave other truth tests alone. Compare
against the version with only the direct-call shortcut before retaining
any part of this experiment.

## Results

The unmodified parent 751efb0ee7 passed 20 of 30 length and scalar-argument
tests. The ten failures were name assertions for missing private versions.
All 30 pass here with allocation verification. Merely counting definitions
restored scalarization in the full clsx benchmark (167 values in a range
of 260). The signed argument-count fact also removed the redundant loop
copy. The resulting body needs 80 values in a range of 141. In the
joinWords test, the original uses 142 values in a range of 183 and the
length version uses 151 in a range of 197, so the sparse budget check
still makes an additional fixed-arity version possible.

Local Apple arm64 medians on 2026-12-28 at 12:45 CET in milliseconds.
Each fresh process ran 1,000 warm-up calls and a timed million calls
of clsx 2.1.1. One round discarded, 20 retained, rotating order and seed.
The varying control alternates the first input with empty text and the
second with a string containing a surrogate pair. All warm-up and timed
checksums agreed, including seven extra counts from 1 to 30,001.
Separate Node traces confirmed TurboFan OSR on both drivers.

| Input | Node 24.24.0 | Bun 1.5.0 compile | Native parent | Native here | Wins over Bun |
| --- | ---: | ---: | ---: | ---: | ---: |
| Standard | 40.347 | 12.488 | 14.756 | 9.558 | 16/20 |
| Varying | 28.574 | 9.179 | 15.513 | 10.785 | 5/20 |

This build won 19/20 pairs against the parent and 20/20 against Node on
each driver. Launch through exit with no calls took 7.081 and 6.701 ms
here, 6.507 and 6.782 on the parent. Both native files shrank by 224 bytes.
Other local checks were running, so these comparisons do not establish
a startup improvement.

For prepared Wasm, the standard string driver improved from 23.50 to
17.00 ns on WasmGC and 23.25 to 13.50 ns on linear memory. The varying
driver improved from 24.00 to 15.75 and 22.24 to 13.75. An extra guard
on truth conversions cost time on the standard workload on both targets
and was discarded. Numeric and array inputs are still faster in V8.

An additional control with only a custom toString trapped in the existing
realm dispatcher on the parent and the candidate. A conversion with an
explicit valueOf, including a throw and a subsequent call, agrees with
Node. The optimization does not support additional realm builtins.

## Repeat with larger batches

Measured CPU time on the calling thread in ns per call, with 15 warm-up
groups followed by 45 groups of 16,000 or 16,001 calls. Each group rotates
the five implementations in one Node process. All checksums matched.
The ten Wasm binaries rebuilt from source with allocation verification
were byte-identical to the measured ones.

| Input | JS on V8 | WasmGC parent | WasmGC here | Linear parent | Linear here |
| --- | ---: | ---: | ---: | ---: | ---: |
| Standard | 38.69 | 24.63 | 16.13 | 22.75 | 14.06 |
| Varying | 24.31 | 27.87 | 16.44 | 23.56 | 14.62 |
| Numeric | 23.12 | 41.19 | 37.94 | 38.31 | 33.19 |
| Arrays | 76.63 | 201.36 | 193.19 | 175.36 | 170.75 |
| Mixed | 64.31 | 211.49 | 201.50 | 208.74 | 203.42 |

Both string cases beat the parent in 45/45 pairs on each target.
Linear mixed results changed direction. The first run rose from 198.00
to 203.95 ns. This repeat fell from 208.74 to 203.42 ns with 36/45
wins. Treat this case as inconclusive. V8 remains ahead on the three
non-string controls.
