---
id: 8351
title: "Inline profiled direct calls in structured Prepared callers"
status: done
completed: 2026-12-23
sprint: current
created: 2026-12-21
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [7682, 2856]
assignee: "ttraenkler/codex"
---

## Evidence

On the local merge c169713bbdc74 of #8393 and main, warm esbuild and Axios training produced 23 direct edges with 61,999 observations. Adding their heat to the guarded profile produced byte-identical raw Acorn Wasm. The measured isNewLine edge with 6,760 hits has a 27-instruction body. A nested buffer anywhere in its caller prevents inlining.

## Implementation Plan

#8888 replaced the traversal of this issue: the inliner in `inline-small.ts` visits nested buffers itself, renames the result of a copied call in the whole caller, and copies callees of up to ten operations without a profile. What stays of this issue is `selectHotCalls` in the same file. It chooses the measured calls of larger callees:

- A call needs at least 64 training hits. In a caller with a loop, a branch or a `try` it also needs 16 hits per unit of estimated growth.
- In such a caller, a call of the shared read normalizer (`sharedReadBase`) stays, because the backend looks for it.
- A callee with slots is not chosen where its call stands in a loop. It then does not use up the growth for the next callee.
- The copies may add 320 to a caller and 2,200 to the program.

## Quality and acceptance

One routine clones operands, definitions, source frames and allocations for every copy, with or without a profile. The allocation registry stays valid in any order of the functions. The thresholds and budgets are tested on the IR, because later Wasm passes can inline a call on their own.

## Results

The measurements are from the traversal before #8888.

The initial structured expansion replaced 354 fused reads with generic gets on the self-parse. Removing runtime support targets from the training input restored those reads in isolation. The final implementation protects the shared read normalizer by its derived identity and requires at least 16 training hits per unit of estimated growth for structured sites. This density threshold is a heuristic. The profile includes all direct edges.

With the same external training, 559 calls to isNewLine and 559 numeric projections disappear per complete self-parse. No other direct-call counts change. The optimized module with branch hints grows from 2,190,811 to 2,190,969 bytes. The unfiltered prototype was within timing noise. The purpose of this change is to expose the computation to later passes safely.

The allocation-order regression failed before deferred retirement and passes in both orders afterwards. The focused suite covers allocation liveness, both thresholds, the shared read normalizer, slots in a loop and both budgets.

Six rotated process groups on Node 25.9.0 with 48 warmups and 24 pairs each. Warm medians in ms were 8.977 candidate, 8.984 and 8.865 identical controls, 4.198 native V8 and 76.936 historical direct Wasm. Paired time was 1.15% higher than the center of the controls, with only two of six groups faster. No demonstrated speedup. This provides a guarded way to expose previously unreachable call bodies to downstream analysis.

Covered by `tests/issue-8351-structured-inline.test.ts`. Landed with the combined Acorn stack of #7682.
