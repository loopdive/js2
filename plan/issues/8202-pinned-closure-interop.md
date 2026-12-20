---
id: 8202
title: "Exercise closure dispatch with the standalone default and explicit host bridge"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: easy
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [1712, 3520, 8089, 8057]
assignee: "ttraenkler/codex"
---

# Pinned closure tests on standalone

Five pinned assertions fail on main at 73fe8366cc46e. Standalone returns
opaque native strings and omits compiler bridge exports by default. These
failures interrupt edition validation in the merge queue.

## Implementation Plan

- Compare the exact strings inside the module after dynamic prototype
  dispatch. Enable the inspector to exercise both raw closure dispatchers.
- Check absence of compiler aliases and the manifest by default. Preserve
  user exports and the constructor result in both modes. Keep the identity,
  classification, manifest bit and alias collision checks with the bridge enabled.
- Run the pinned selection in one fork with the CI heap limit. Keep all
  selected tests and the compiler unchanged.
