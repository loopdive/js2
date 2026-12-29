---
id: 10423
title: Budget large standalone package optimizations for native Binaryen
status: done
sprint: current
created: 2026-12-28
updated: 2026-12-29
completed: 2026-12-29
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
goal: npm-library-support
related: [6742, 9368, 10402]
---

## Problem

The 76,552,839-byte TypeScript 5.9.3 dynamic module from the large-frame
run had 301,420 ms of optimizer budget remaining. The npm report skipped O1
because its estimate for the JavaScript build of Binaryen was 459,317 ms.
On 28 December 2026 the native Binaryen 132 executable in this checkout
optimized those exact bytes with the normal standalone branch hints in
36,330 ms on two cores. The 66,809,332-byte result validated, had no
imports, and matched 143 length checks. A smaller artifact is useful even
when warm results are uncertain.

## Implementation Plan

- Check how the existing executable resolver in `src/wasm-opt-path.ts`
  can identify the native tool reliably. Use a conservative default if
  the tool or its origin cannot be determined.
- In `scripts/lib/npm-compat-opt-budget.mjs`, take that measured cost into
  account for large standalone graphs. Retain the deadline, fallback,
  attempt logs and validation. Never select by package or workload.
- Test the O1 decision at the observed size and deadline, current JS
  policy, tiny budgets and failures in
  `tests/issue-6742-wasm-opt-budget.test.ts` or a focused new suite.
  Compare the real TypeScript module and check unrelated packages.
  Record compiler time, startup, size and execution separately.

## Scope

The existing PATH-keyed cache now records the origin of the selected
executable alongside its path. Both callers use the same lookup and
version probe. Only the native platform package qualifies. PATH overrides,
JavaScript builds, unresolvable tools, custom optimizers, linear memory,
O2, O4 and modules up to 12 MB keep the existing policy.

The attempt budget uses 2,000 ms per raw MB for native O1 on larger
standalone modules. This gives the example 153,106 ms, over four times
the two-core measurement. The resolver runs only if it can change the
decision. Its time comes out of the deadline. The 25% measurement reserve,
attempt cap, level selection, optimizer flags and receipts stay unchanged.

## Verification on 29 December 2026

The replay used Node 25.9.0, Binaryen 132 and base `0a252281bbf48e`.
The input came from the 28 December dynamic TypeScript 5.9.3 report
(`ts4.json`, revision `d21992560e970e`). Its Prepared compile took
1,684.91 s. The replay starts at the saved raw bytes.

- Raw SHA-256 `fbd6f945737767c94912c44e4157539f4cd865285675f96f4ad6d84590c9e19e`.
  With the normal O4 request and the original 301,420 ms remaining,
  the size ceiling selected O1. Resolution took 79 ms. One core took
  41,466 ms for O1, 41,545 ms including resolution. The separate replay
  process took 195.31 s including a slow tsx startup before the deadline
  was set.
- O1 SHA-256 `f121445727c463ec5e85f23529994afb5a555ca624ff0466cbb1d66fd3b467aa`.
  The one- and two-core results matched. The saving was 9,743,507 bytes
  (12.73%). WebAssembly validation passed with zero imports. All 143
  dynamic cases matched Node for `transpileModule(source).outputText.length`
  across seeds −6 through 6. This checks lengths only.
- The 28 December `cross6.json` comparison used those exact hashes. Each
  of six groups ran 80 warmup and 60 timed batches of 100 operations.
  Medians across groups follow. O1 won three groups. The paired O0/O1
  time ratio ranged from 0.592 to 1.298 with a median of 0.941. There is
  no reliable warm speedup.

| Phase | O0 | O1 | Node |
| --- | ---: | ---: | ---: |
| Wasm module compile (ms) | 202.50 | 198.54 | — |
| Instantiate (ms) | 210.76 | 206.67 | — |
| Explicit init (ms) | 0.0016 | 0.0016 | — |
| First batch of 100 (ms) | 565.78 | 473.19 | 96.63 |
| Warm time per operation (µs) | 591.80 | 704.74 | 255.15 |

The website's 28 December report supplied 134 raw sizes up to 12 MB from
67 packages. Against the base, all 938 decisions at seven remaining
budgets agreed (0, 5, 20, 80, 120, 301.42 and 600 s). These controls
compare the first attempted level and timeout or the skip record.
They do not rerun package code.

All 43 tests passed across the budget, native CLI, bounded child, browser
and new `issue-10423` suites. Plain Node without a TypeScript loader kept
the existing skip decision. TS7, LOC, function, flat-directory, coercion,
oracle and dead-export checks passed. Test262 was not run locally.
