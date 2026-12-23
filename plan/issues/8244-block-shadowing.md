---
id: 8244
title: "Keep block lexicals separate from outer locals and module storage"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [3783, 4453, 7624]
assignee: "ttraenkler/codex"
---


## Problem

The Prepared lowerer copied outer bindings into a child block and rejected
its lexical declarations as redeclarations. An inner let or const needs a
distinct location even when an outer binding has a module storage entry.

## Resolution

Hide the matching outer local and its module home together while lowering
the block. Restore the original binding before control-flow facts are joined.
Preserve writes to unrelated outer bindings. Require a simple declaration
with no potential read before initialization, dynamic scope or nested capture.
Keep catch heads and loop headers separate from ordinary block bindings.

## Verification

- Check local writes, mixed representations, nested blocks, abrupt exits,
  temporal dead zones and duplicate declarations against Node.
- On 375e81ce7da04 and Test262 b363f29d3c43 the matched 44 redeclaration
  failures move from zero to 24 verified standalone IR passes. Seven are
  ES5 and 17 are ES2015. The other 20 remain unresolved.
