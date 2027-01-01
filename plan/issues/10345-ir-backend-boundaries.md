---
id: 10345
title: "Bound direct IR imports of WasmGC and reduce cycles in the program layer"
status: in-review
sprint: Backlog
created: 2026-12-28
updated: 2026-12-28
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: refactor
area: ir
goal: dev-velocity
parent: 10339
assignee: "ttraenkler/codex"
---

# Bound direct IR imports of WasmGC and reduce cycles in the program layer

## Problem

At d06378f37a, the value-import graph contained 27 dependencies from IR to the WasmGC backend and 107 from the backend back to IR. Ten of the 27 started in `src/ir/prepared-program/program-consumer.ts` and six in `program-physical-plan.ts`. The documentation claims `check:ir-layering` rejects backend dependencies even though it only checks higher layers. The largest mutually reachable group contains 100 files under `src/ir/program` with 421 distinct directed pairs. The inventory labels thousands of future constraints as unenforced.

## Implementation Plan

- Share the import-cycle scanner, path resolution and base reconstruction. Reject new file pairs and type-to-value changes, even when the import count stays flat. Reuse `dynamic-value-types.ts` and the existing `Arm` type. Avoid duplicate scanners and local type copies.
- Recount imports with `scripts/check-import-cycles.mjs` and `scripts/check-compiler-boundaries.mjs`. Inspect `scripts/check-ir-layering.mjs` and `docs/architecture/codegen-axes.md` together. Prove a new direct backend dependency outside the existing boundary fails the check. Cover type-only imports and an unrelated allowed edge as controls.
- Identify a self-contained helper near `dynamic-value-chains.ts` and remove a needless value import cycle where feasible. Keep backend-specific allocation in the backend. Recount the group, check byte-equivalent outputs and document residual dependencies.
- Keep a clear distinction between intended architecture, current inventory and rules actually enforced. No blanket exemptions or generated budget changes.

## Result

`check:ir-layering` now scans the 1,281 IR TypeScript modules and compares concrete backend dependencies
by source and destination against the change base. It reuses the import-cycle check's reference scanner
and reconstruction of the earlier tree. A new pair fails even if another pair disappeared. A type-only
edge can replace a runtime dependency. The reverse transition fails. Computed module references whose
destination cannot be established also fail. The existing higher-layer rule stays unconditional.
The IR quality lane selects the first parent on pushes and merge groups.

Six import sites now take constants and builders directly from `dynamic-value-types.ts`. The two
function modules, string positions, number formatting, prototype links and proxy dispatch no longer
load `dynamic-value-chains.ts` just for its re-exports. Allocation and lowering stay in their backends.

| Value-import graph at `ea111ca3a8317f`, 3,069 files | Before | After |
| --- | ---: | ---: |
| Directed pairs across the graph | 15,348 | 15,344 |
| Files in the largest strongly connected component | 100 | 88 |
| Directed pairs inside it | 421 | 349 |
| Reciprocal file pairs inside it | 8 | 6 |
| Multi-file strongly connected components | 3 | 3 |

Both scanners still find 27 runtime dependencies from IR to WasmGC and 107 in reverse.
The inventory adds 10 and 71 type-only pairs respectively. The inventory is valid and the target
architecture remains incomplete. It reports 12,328 unenforced findings and two computed imports outside
IR. This change adds no exemptions and leaves generated budgets alone.

## Verification

- The previous checker accepted a synthetic IR import of a WasmGC store. The new checker rejected
  that file pair and accepted the independent shared-module control.
- 62 tests across the IR layering, import-cycle and workflow graph suites passed. They include
  same-count replacements, re-exports, dynamic imports, type-only edges and runtime upgrades.
- An independent review found two gaps. Paths that leave and re-enter `src` escaped the layer
  check. Git quoting hid non-ASCII names from the earlier tree. Four path checks and one actual
  repository fixture failed before the fixes. Both checks now use the same path resolver and
  read NUL-delimited paths for tracked and untracked files. Number formatting imports the
  existing `Arm` type directly.
- Compiled and ran five JavaScript programs on standalone WasmGC and linear memory at the base
  and after the change. All ten Wasm binaries and execution results matched. The probes cover
  string positions, number formatting, function calls, proxies and prototype lookup.
