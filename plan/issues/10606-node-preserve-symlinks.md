---
id: 10606
title: "Preserve CommonJS dependency and main symlink identities independently"
status: in-progress
assignee: ttraenkler/codex
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10591, 10593, 10604]
---

# Preserve CommonJS dependency and main symlink identities independently

## Implementation Plan

- Resolve CommonJS imports through Node's own isolated loader when the
  command preserves symlinks. Keep package map and path options together.
- Give preserved paths their own graph keys and cache records. Check entry
  containment by real path even for a preserved main filename.
- Compare default, dependency-only and main-only semantics, cache aliases,
  and the original Node symlink fixture on both Wasm targets.
