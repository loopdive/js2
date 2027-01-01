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
3. The bodies stay in columns until the module is encoded. Once all are written, jsdom is at 3.9 GB, but the steps behind
   made objects of every body again and a second time to count the depth of recursions: out of memory at 11.2 GB.
   - `src/wasm/physical/stored-body.ts` has what a step needs to go without the objects: `lookAtBody`, `changeBody` (the
     widening of block types, `widenNonDefaultableTypes`) and `headOf` (`packFunction`).
   - `unpackWhenRead` in place of `unpackModule` in front of `countStackDepth`, which reads one body at a time and stores
     what it writes. It knew a `try` by its object, which is another one at each look. `guardedCycles` answers for what a
     `try` runs instead (`leads`), so no table of `try`s is needed.
   - The slots to widen are collected only where the self-checks compare them (`wideningSlots`).
4. What jsdom needs on top: `copyRealms` reads all bodies with `lookAtBody` (2.6 GB), and a quick standalone build
   shares the locals of its oversized functions, as a quick WASI build does (issue 10402). One function of jsdom had
   26,537 locals, for which V8's first compiler took more than 15 GB.
5. The step that adds the host's clock and random numbers renumbers functions in GC instructions, and made objects of
   every body for that (4 GB in jsdom). `gcProgram` and `importHostFunctions` now change a stored body when it is read
   (`withChangedBody`, `changeBody`). `liveFunctionShifter` had its own walk over nested lists for callers that are
   gone: it uses `walkInstructionDag`.

Acceptance: same bytes, no slower, one walk of the alias chain.

## Result

- jsdom 30.0.1 compiles as a whole package for the first time: 2,287 s and 171 MB with `quick-build` at a heap limit of
  11.3 GB (2027-01-01). V8 loads it. Its start then needs more of Node (issue 10926).
- Byte identity: 805 programs same as main, also with every single body stored (`STORED_TOGETHER = 1`). Only quick
  standalone builds with functions of 4,096 locals or more have other bytes.
- axios 1 with Node's http (`quick-build`, 42.5 MB): same bytes, peak 5,362 -> 4,951 MB, 496 -> 498 s, before step 3.
  Both ran at the same time.
- `tests/issue-10882.test.ts`, `tests/issue-10402-large-reference-frames.test.ts`.
