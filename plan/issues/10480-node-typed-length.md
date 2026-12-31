---
id: 10480
title: "Report the original invalid TypedArray length in Node RangeErrors"
status: done
completed: 2026-12-29
assignee: ttraenkler/codex
created: 2026-12-29
updated: 2026-12-29
priority: high
horizon: m
feasibility: medium
task_type: bugfix
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [7978, 10475]
---

# Invalid TypedArray lengths

The first assertion in Node v24.24.0 test/parallel/test-buffer-alloc.js
expects the original argument in the RangeError from Uint8Array. The
realm's generic ToIndex currently throws "Invalid index".

## Implementation Plan

- Share the safe integer check from bitCount in dynamic-bigint-width.ts
  via dynamic-number-steps.ts. Keep the existing BigInt diagnostic.
- In dynamic-typed-array.ts, format the original primitive on the error
  branch only. Preserve ToNumber exceptions, buffer offset semantics,
  allocation limits and the observable order of prototype lookup.
- The failing comparison also exposed the optimized numeric allocation.
  Keep the original f64 in typed-array-allocation-lowering.ts and defer
  the message in throw-type-error.ts until the bounds check fails.
- Compare exact messages and valid lengths with Node, including fractional
  input and numeric strings on WASI and linear. Exercise BigInt widths,
  the original Buffer test and the existing TypedArray suites. Compare
  generated Wasm size and valid construction timings before and after.
- Reproduced the bound-function trap expectation on the unmodified base.
  Compare the exact exception to Node for both BigInt and asUintN, with
  the usual wrong-answer control.

## Result

The two Node comparisons failed before and passed after the change on
WASI and linear. Negative fractional numbers keep their original value,
and numeric strings keep their spelling. ToIndex now has one shared
check for BigInt widths and primitive TypedArray lengths with distinct
diagnostics. Both allocation forms build the text on failure only.

All 13 BigInt width cases pass with the corrected bound-function check.
For a WASI command constructing 20,000 small arrays, the median of seven
process medians was 3.284 ms before and 3.207 ms after. The module grew
from 116,068 to 116,290 bytes.

On d6ef6aa90cb8 with the seven vm compiler and runner files from
72ec3c71364f, measureFile reported Invalid index for the unchanged
parallel/test-buffer-alloc.js before and a verified pass after. All
132 tests in five targeted suites passed on d6ef6aa90cb8 with this
change alone. A separate public WASI project with the Node platform
still lacks the fetch global read by Node's test/common/index.js.
