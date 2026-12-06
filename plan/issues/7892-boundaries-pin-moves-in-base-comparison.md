---
id: 7892
title: "Pin the compiler-boundaries moves table in the base comparison"
status: ready
sprint: Backlog
created: 2026-12-06
updated: 2026-12-06
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: tooling
goal: ir-full-coverage
assignee: "ttraenkler/L7704"
depends_on: [7873]
related: [3518]
---

# Pin the compiler-boundaries moves table in the base comparison

Follow-up from #7873's gate change (lead decision 2026-12-06).

## Problem

`scripts/check-compiler-boundaries.mjs` compares the policy with the base commit's policy and pins the evidence
records (`evidence-denominator-changed`), but not the `moves` table. Evidence is searched along move chains (#7873).
So a move change can carry held symbols to a new path without review. A second move from the same `from` is
already an `invalid-move`, which leaves two routes:

- **Editing an existing move.** Changing `to` or `symbols` of the move from
  `src/runtime/wasmgc/async/prepared-async-frame-engine.ts` re-homes `get`, `set`, `constant`, `physicalIndex` and
  `sameType`; dropping its `symbols` list would also carry `resources`, `preflightPreparedFrame` and
  `emitPreparedFrame` to the dispatch file.
- **Adding a move from a chain's end.** A move from `src/runtime/wasmgc/frame/prepared-frame-dispatch.ts` extends
  the chain of the five carried symbols. Main followed one hop only, so this route is new with #7873.

## Implementation Plan

To be detailed when picked up:

- The base comparison treats two changes as reviewed changes that need an explicit marker in the policy:
  - any change to an existing `moves` entry;
  - any added move whose `from` is a path in some evidence record's chain.
- This changes how every future move is reviewed, so it gets its own review (lead decision 2026-12-06).

**Acceptance:**
- A test for an unmarked added move from a path in an evidence chain: the comparison fails.
- A test for an altered move: the comparison fails.
- The existing moves pass against main.
