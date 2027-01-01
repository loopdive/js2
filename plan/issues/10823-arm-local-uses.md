---
id: 10823
title: "Collect the writes of a repeated branch while counting its local accesses"
status: done
completed: 2027-01-01
created: 2027-01-01
updated: 2027-01-01
assignee: ttraenkler/codex
priority: high
reasoning_effort: high
feasibility: easy
task_type: performance
goal: performance
area: codegen
related: [9564, 10721]
---

## Problem

The pass that shares equal branches traverses each candidate once to count
local accesses and then again to collect writes. In a replay of two large
TypeScript checker functions, 71,558 instructions led to 2,033,744 visits
through PackedCode.walk. This replay uses already lowered linear Wasm.
The compiler normally runs this pass before lowering and before reusing
locals. The replay cannot measure the cost of the full checker build.

## Implementation Plan

In `src/wasm/physical/shared-arms.ts`, collect the written locals in the same
walk that counts accesses. Count every reference to a nested list while
visiting its contents once. Preserve the order of the first writes, including
local.tee. Keep the existing checks for outside references, incoming values,
control flow and temporary objects.

Extend `tests/issue-9564-shared-arms.test.ts` with nested writes and an
observable use outside the candidate. Exercise both backends. Compare
the original and changed pass on the same small replay and check the
resulting functions, signatures and instructions for exact equality.

## Results

On 2027-01-01, Node 25.9.0, base `c8fd64c1f8f`. The two bodies are
`<module-init>__closure_3__closure_15852` and `...15853` from the saved
TypeScript 5.9.3 linear checker at `4e8557882524` (Wasm SHA-256
`6f2ae9cfa0ac8d2f72bc17029084cee6844855fa14f7a5a371e636ef041976bf`).
The probe reconstructed the bodies as trees and packed them afresh for
each run. Timings cover only the pass.

- Visits through `PackedCode.walk` fell from 2,033,744 to 1,088,825.
  Both versions created one helper. Serialized functions and types matched.
- After two warmups per version, 12 pairs alternated order on a shared
  machine. Medians were 166.72 and 136.69 ms. The median paired reduction
  was 15.62%, with the change faster in nine pairs.
- All 52 tests in the shared-arm, packed-list and packed-code suites passed.
  All 17 table cases in the shared-arm suite produced identical binaries on
  both WasmGC and linear memory (34 comparisons against the original pass).

The two functions lack the original graph sharing and use already recycled
locals. The timings give no estimate of the full checker build time.
