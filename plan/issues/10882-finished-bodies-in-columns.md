---
id: 10882
title: "Large programs: finished bodies wait as instruction objects, and the allocation sites are held twice"
status: done
assignee: ttraenkler/npm
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: performance
area: codegen
language_feature: compiler-internals
goal: npm-library-support
sprint: current
related: [10007, 10839, 10868]
---

# Large programs: finished bodies wait as instruction objects, and the allocation sites are held twice

While the bodies of a program are lowered, its IR and all plans are alive. The bodies that are finished wait beside them
as instruction objects, about 100 bytes each. jsdom 30.0.1 begins this step at 9.9 GB (sampled live heap, 2027-01-01) and
runs out of 11.3 GB in the middle of it.

`preparedAllocationSites` restores a whole registry, with a map per metadata row, only to ask what a site resolves to:
323 MB in the same build.

## Implementation Plan

1. `src/wasm/physical/stored-bodies.ts`: the ledger (`PhysicalModuleReservations.fillFunction`) gives each body of the
   program to `StoredBodies`. 1,024 together go into the columns that the later passes use already (`PackedCode`). The
   first read of `body` makes objects again. The check of the finished module (`referenceDemand`) only looks
   (`lookAtBody`), so that happens once the IR is released. With the self-checks on the ledger
   compares the objects themselves, so nothing is stored then.
2. `allocationSitesOf` in `src/ir/analysis/alloc-registry.ts`: `resolve` over the snapshot itself. `resolve` and
   `canonicalIndex` walked the alias chain in two copies. There is one now.

Acceptance: same bytes, no slower, one walk of the alias chain.

## Result

- Byte identity: 805 programs same as main, also with every single body stored (`STORED_TOGETHER = 1`).
- axios 1 with Node's http (`quick-build`, 42.5 MB): same bytes, peak 5,362 -> 4,951 MB, 496 -> 498 s. Both ran at the
  same time.
- `tests/issue-10882.test.ts`.
