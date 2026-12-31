---
id: 9871
title: "Reuse a resolved receiver field for a dense array tail"
status: done
completed: 2026-12-26
sprint: current
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: high
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [7682, 8536]
---

## Implementation Plan

Separate method read planning into src/backend/wasmgc/program/receiver-read-plan.ts.
Keep the existing traversal, literal identity checks and single-write requirement.

Use the receiver layout of a Prepared method for the array tail probe
on the same saved receiver and a literal key. Carry the reserved function
index and dense array types from src/backend/wasmgc/program/native-realm.ts
through src/backend/wasmgc/program/receiver-layout-bodies.ts. In
src/backend/wasmgc/program/receiver-layout.ts use the existing field
binding at this site only. On a missing or retired binding keep the
original probe and its JavaScript fallback. Do not retain a payload across
a call or invoke a getter speculatively.

Share the last-element operation with the ordinary probe in
src/runtime/wasmgc/values/one-step-access-bodies.ts. Keep one dense array
check and one implementation of the hole and length rules. Exercise
replacement, prototype lookup and observable accessors in
tests/prepared-array-tail-read.test.ts. Inspect actual Wasm, code size,
paired time and CPU with unmodified Acorn supplied at runtime. Check
exact trees, tokens and mutations. Keep the self-parse out of training.

## Result

The two tail tests pass for ordinary and bound receivers. Neither the
general probe nor its fallback needs an additional descriptor fetch on
a hit. A separate nested-field coverage assertion fails on both this
branch and the clean base. Exact trees, tokens, API and 522 mutations
match in the raw, O3 and externally profiled comparisons. The four
existing setPrototypeOf exclusions remain outside the sample.

On main after PR #9604 the warm full Acorn 8.16.0 self-parse enters the
tail helper 45,282 times before optimization. This change brings that
to 1,920. Dynamic operations in a separate profiled Wasm run fall from
162,371,517 to 160,268,021. Profiled size falls from 1,672,590 to
1,671,405 bytes. In 186 matched TurboFan bodies the aggregate size fell
908 bytes, while the affected scanner body grew 120 bytes.

In 18 groups the median paired change was -0.56% wall and -0.66%
thread CPU on Node 26.15.1 ARM64 with held-out input and external
profile feedback. This is within control dispersion. With six other
queued changes the median paired gain was 1.08% wall over that stack,
with shorter wall time in 16 of 18 groups.
