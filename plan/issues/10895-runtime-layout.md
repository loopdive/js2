---
id: 10895
title: "Group Node, WASI and Component Model sources and tools by runtime"
status: done
assignee: ttraenkler/codex
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: s
feasibility: medium
task_type: refactor
area: compiler
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10870, 10482]
# Same 2,853-line generated file at its new path. No new runtime modules.
loc-budget-allow:
  - src/node/library/generated/node-files.ts
# The directory view changes with the relocation. The full reference graph is identical.
import-cycles-allow:
  - backend->wasi: 1 # 2027-01-01 (#10895): existing imports regrouped by runtime
  - checker->node: 2 # 2027-01-01 (#10895): existing imports regrouped by runtime
  - compiler->node: 6 # 2027-01-01 (#10895): existing imports regrouped by runtime
  - ir->node: 4 # 2027-01-01 (#10895): existing imports regrouped by runtime
  - ir->wasi: 5 # 2027-01-01 (#10895): existing imports regrouped by runtime
  - ir-option->wasi: 7 # 2027-01-01 (#10895): existing imports regrouped by runtime
  - native->wasi: 10 # 2027-01-01 (#10895): existing imports regrouped by runtime
  - node->checker: 3 # 2027-01-01 (#10895): existing imports regrouped by runtime
  - node->compiler: 7 # 2027-01-01 (#10895): existing imports regrouped by runtime
  - node->ir: 25 # 2027-01-01 (#10895): existing imports regrouped by runtime
  - node->project-resolution.ts: 1 # 2027-01-01 (#10895): existing imports regrouped by runtime
  - node->resolve: 20 # 2027-01-01 (#10895): existing imports regrouped by runtime
  - node->wasi: 5 # 2027-01-01 (#10895): existing imports regrouped by runtime
  - project-resolution.ts->node: 2 # 2027-01-01 (#10895): existing imports regrouped by runtime
  - resolve->node: 4 # 2027-01-01 (#10895): existing imports regrouped by runtime
  - runtime->wasi: 5 # 2027-01-01 (#10895): existing imports regrouped by runtime
  - stdlib->wasi: 1 # 2027-01-01 (#10895): existing imports regrouped by runtime
  - wasi->backend: 2 # 2027-01-01 (#10895): existing imports regrouped by runtime
  - wasi->ir: 3 # 2027-01-01 (#10895): existing imports regrouped by runtime
  - wasi->ir-option: 1 # 2027-01-01 (#10895): existing imports regrouped by runtime
  - wasi->native: 2 # 2027-01-01 (#10895): existing imports regrouped by runtime
  - wasi->node: 3 # 2027-01-01 (#10895): existing imports regrouped by runtime
  - wasi->runtime: 17 # 2027-01-01 (#10895): existing imports regrouped by runtime
  - wasi->stdlib: 2 # 2027-01-01 (#10895): existing imports regrouped by runtime
---

# Runtime layout

## Implementation Plan

- Move the dedicated sources into src/node, src/wasi and src/component-model
  and mirror those owners under scripts. Keep shared compiler facilities
  and independent test, example and website trees in their existing roles.
- Update imports, generators, runtime discovery, boundary inventories,
  path budgets, consumers and documentation together. Preserve virtual
  filenames and runtime identifiers.
- Check generator reproducibility and emitted texts, type checking,
  architecture gates, Node execution, WASI and Component Model tests.

## Result

Moved 395 files. The directory map and entry points are in docs/compiler.md.
Node tools share one repository root. Library source lookup maps virtual
WASI names to scripts/wasi/node for both reads and directory enumeration.
The realm generator uses one owner map for source and output directories.

Compared the complete src reference graph with the parent using the
repository scanner and the file move map. All 25,734 references in
3,698 files match after substituting paths, including 18,622 resolved
value edges. Only the grouping by top-level directory changed.
The generated Node file still has 2,853 lines. Its source path comments
and the checksum of the stand-ins changed with the directory names.
The compiler boundary inventory keeps the original layers.

The Node, realm and library facts generators passed their check modes.
The runtime inventory test also checks that the WASI names enumerated
from disk match the shipped entries. See the PR for test runs.
