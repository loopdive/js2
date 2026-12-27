---
id: 9843
title: "Keep direct string methods across harmless computed reads"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: high
feasibility: medium
task_type: performance
area: ir
goal: npm-library-support
related: [8624, 9835]
---

# Keep direct string methods across harmless computed reads

## Problem

The full-text clsx control sums every returned UTF-16 code unit. In main 59b09226d362e, the generated loop looks up charCodeAt again for every character. The whole-program check loses the proof on two array index reads and a computed truth test in a different function. Removing the check for diagnosis alone saved about a third of elapsed time. The compiler must keep detecting reflection, mutations and indirect calls.

## Implementation Plan

- In src/ir/realm/pristine-prototypes.ts separate reads whose value can hand out a prototype from those that only inspect truth. Keep evaluation of getters and key expressions. Reject any case that could call or retain a reflective value.
- Reuse the cached storesOf walk through localVarStores in src/ir/analysis/ast-scope.ts to handle local numeric keys including counters declared without an initializer. Leave global and ambiguous names alone. Reuse the direct string method pass and its receiver checks. No new backend, loop or package recognizer.
- Test positive and negative proof cases, observable effects and replacements on both standalone targets. Compare full-string reads, length-only calls and an independent package with main, V8 and direct Wasm. Track bytes separately.

## Measurements

On 2026-12-26 with Node 25.9.0, compare Prepared IR on main 59b09226d362e and this change independently of the length specialization. Use the pinned clsx entry, O4 with names, and the same JS driver on all four paths. Build the first input as `"foo-" + runtimeSeed + "-" + index` with seed 3751. Call `clsx(first, "bar")`, then sum every UTF-16 code unit using `charCodeAt`. Times include input construction, clsx and consuming the text. Most savings are in the consumer. The generated WasmGC loop now reads the code unit directly instead of dispatching through `__call_fn_method_1`.

Two fresh processes per target rotated the order with opposite starting orders. Each ran three untimed batches followed by twelve measured batches of 360,000 calls per lane. All checksums matched native JS. Report warm medians in ns per call, median paired time reduction and median paired speed relative to native V8. The direct comparison uses the old standalone compiler in both series.

| Target | Main | Change | Direct | V8 | Time saved | V8 speed | Bytes main → change |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| WasmGC | 150.56 | 95.40 | 292.56 | 79.81 | 36.78% | 0.833× | 69,801 → 67,593 |
| Linear | 133.49 | 91.14 | 288.14 | 78.33 | 31.20% | 0.866× | 97,558 → 93,248 |

The change won all 24 pairs on both targets. The standard dynamic clsx length driver and cookie produced byte-identical binaries before and after on each target. Their paired time movements were below 1%. All six reviewed binaries matched the timed artifacts byte for byte.

### Build and startup

Medians in ms except the last column. Four builds per target and revision, two samples for module construction, initialization and first single call. Empty calls use the same timed harness with zero iterations. Other tests ran concurrently for part of the experiment. Treat startup times as descriptive.

| Target | Compiler | O4 | Module | Init | First | Empty call µs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| WasmGC main | 778.0 | 277.5 | 0.358 | 0.118 | 1.244 | 2.54 |
| WasmGC change | 756.4 | 275.4 | 0.355 | 0.116 | 0.551 | 2.77 |
| Linear main | 530.9 | 266.1 | 0.286 | 0.051 | 0.948 | 3.02 |
| Linear change | 482.8 | 235.5 | 0.239 | 0.046 | 0.544 | 3.29 |

## Checks

All 52 new tests passed. The five focused suites had 211 passes and two failures. Both failures also reproduced on clean main in the existing direct string method comparison assertion on WasmGC and Linear. Returned values matched. A separate control checks the generated helper with intact and replaced methods on both targets.

The targeted standalone IR test262 comparison covered the same 269 files across editions for charCodeAt, charAt, indexOf, Array push, for-in, logical AND and OR, and property accessors. Both sides passed 268 and failed Array/prototype/push/throws-with-string-receiver.js. Of those files, 239 reached the test with verified compiler paths and 30 passed before execution. Verdicts, execution paths and recorded source hashes agreed throughout.
