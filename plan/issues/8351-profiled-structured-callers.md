---
id: 8351
title: "Inline profiled direct calls in structured Prepared callers without renaming caller values"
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

Use the existing hot edge budget in inline-small.ts. Preserve the original result SSA id by assigning it to the copied return definition. Visit nested buffers in place and use fresh ids for other definitions. Decline slot-bearing bodies, ambiguous definitions and returned parameters. Keep the unprofiled path unchanged. Check nested uses and misses with the IR verifier, then compare full Prepared Acorn against controls and native JS. Reject any semantic drift. Report size separately.

## Quality and acceptance

Keep one operand, definition, source-frame and allocation cloning routine for both caller shapes. Only the choice of result id and the traversal differ. Both paths must leave the allocation registry valid regardless of function order. Keep the untrained caller barrier covered directly at the IR boundary, since subsequent Wasm passes can independently inline a call.

## Results

The initial structured expansion replaced 354 fused reads with generic gets on the self-parse. Removing runtime support targets from the training input restored those reads in isolation. The final implementation protects the shared read normalizer by its derived identity and requires at least 16 training hits per unit of estimated growth for structured sites. This density threshold is a heuristic. The profile includes all direct edges.

With the same external training, 559 calls to isNewLine and 559 numeric projections disappear per complete self-parse. No other direct-call counts change. The optimized module with branch hints grows from 2,190,811 to 2,190,969 bytes. The unfiltered prototype was within timing noise. The purpose of this change is to expose the computation to later passes safely.

The allocation-order regression failed before deferred retirement and passes in both orders afterwards. The focused suite covers allocation liveness, source origins, nested uses, slot rejection, cold calls and shared target protection.

Six rotated process groups on Node 25.9.0 with 48 warmups and 24 pairs each. Warm medians in ms were 8.977 candidate, 8.984 and 8.865 identical controls, 4.198 native V8 and 76.936 historical direct Wasm. Paired time was 1.15% higher than the center of the controls, with only two of six groups faster. No demonstrated speedup. This provides a guarded way to expose previously unreachable call bodies to downstream analysis.

Covered by `tests/issue-8351-structured-inline.test.ts`. Landed with the combined Acorn stack of #7682.
