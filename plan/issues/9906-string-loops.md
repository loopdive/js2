---
id: 9906
title: "Reuse a string's flat representation across loop iterations"
status: done
completed: 2026-12-27
updated: 2026-12-27
created: 2026-12-27
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: ir
goal: npm-library-support
related: [9120, 9133, 9843]
---

# Reuse a string's flat representation across loop iterations

On 1bcc9532c4614 the optimized clsx full-result consumer checks the
representation again for each UTF-16 unit. The two whitespace loops in
cookie's valueSlice also issue their own tests. The length-only clsx
driver does not exercise this work.

## Implementation Plan

- Inspect the input to hoistInvariants on both standalone targets. Share
  the existing first-iteration test and loop invariance checks with the
  string read expansion in src/ir/passes. Only move a conversion when
  its input is invariant and the first execution is known. Keep skipped
  branches, changing inputs, out-of-range behavior and exceptions intact.
- Use one representation of the operation for both backends. Reuse
  existing helpers and avoid recognizing particular source text. Check
  nested loops, conditionally evaluated reads and changing carriers.
- Measure dynamic inputs through the complete clsx result, its length
  only and cookie parsing at O4. Compare native V8 and direct Wasm,
  validate results at different sizes and seeds, and report size
  separately. Check the relevant standalone IR test262 verdicts.
- Quality criterion: reuse the existing first-pass guard and dependency
  walk. Keep one proof for both backends and one definition of cheap
  operands for copying a value and copying the loop condition.

## Implementation

Only the native string path can replace the flat-or-flatten choice
with a guarded call. The helper itself returns a flat input unchanged.
The pass keeps the original inline test in sentinel loops. Calling the
helper once per short scan was not a win in cookie's whitespace loops.
Unknown calls can throw even when the effect model records only an
arbitrary write. Stop moving these projections and reads at such a call.

For a zero-based, unit-stride counter, the signed loop condition proves
the unsigned index test for the same string. An increment cannot overflow
because the body only runs below the signed limit. Match the same SSA
value, including two projections of a carrier through an identity
conversion. A negative start, another stride or another string retains
the check. The pass runs after program admission.

## Measurement protocol

Node 25.9.0, arm64, O4 with names. The full-result driver imports clsx
2.1.1 and calls it with a new input on each iteration. The outer loop
returns the sum of all UTF-16 units. This includes construction and
consumption. It is separate from the catalog's length-only measurement.

```js
var first = "foo-" + runtimeSeed + "-" + index;
var text = clsx(first, "bar");
for (var j = 0; j < text.length; j++) checksum += text.charCodeAt(j);
```

All engines run the same driver. Compare five seeds and four small
counts including zero with native JS, then verify every timed checksum.
Rotate the four lanes and reverse the module order in the second process.

## Results

2026-12-27, main d07391e1f29ce. Rebuilt both sides after updating
from 1bcc9532c4614. All twelve modules matched the earlier binaries
byte for byte. Each order has three warmup and 18 measured batches of
240,000 calls after preflight. Warm medians in ns per complete operation.
Savings and speed ratios are medians of paired measurements.

| Backend | Parent | Candidate | Direct Wasm | V8 | Saved | Wins vs parent | V8 speed | Wins vs V8 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| WasmGC | 88.60 | 75.48 | 276.15 | 77.24 | 15.04% | 35/36 | 1.023× | 22/36 |
| Linear | 84.92 | 73.13 | 276.46 | 76.08 | 13.98% | 36/36 | 1.040× | 29/36 |

The two orders gave 0.988× and 1.060× V8 on WasmGC, 1.017× and
1.053× on Linear. WasmGC crossed parity between orders. No claim
of winning on the package in general. The length-only driver and
cookie parsing produce byte-identical O4 modules to the parent on
both targets. The length-only control still reached only about
0.34× V8 in a separate run of 24 batches of 80,000 calls.

Single builds in ms, medians of two process starts for module
construction, initialization and first call in ms. The empty batch
call is in microseconds. The direct compiler time includes O4.
The harness checks native JS first, so there is no isolated JS cold time.

| Backend | Compile | O4 | Module | Init | First | Empty µs | Bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| WasmGC parent | 568 | 294 | 0.357 | 0.117 | 0.572 | 2.10 | 68,240 |
| WasmGC candidate | 563 | 209 | 0.295 | 0.114 | 0.559 | 2.08 | 68,225 |
| Linear parent | 355 | 201 | 0.305 | 0.047 | 0.609 | 2.10 | 94,100 |
| Linear candidate | 346 | 191 | 0.205 | 0.036 | 0.515 | 2.19 | 94,038 |
| Direct Wasm in WasmGC run | 689 | included | 0.351 | 0.123 | 1.027 | 1.96 | 80,087 |
| Native JS | — | — | — | — | — | 0.56 | — |

The focused loop and string suites passed all 50 tests. The standalone
IR comparison on 1bcc9532c4614 covered 292 test262 files in charCodeAt,
charAt, codePointAt, indexOf, for, while and do-while. Both sides
passed 228 execution tests and 64 expected parse failures. None of
these tests changed binary length. The positive tests for the emitted
change are the scanned string in the loop suite and the full driver.
