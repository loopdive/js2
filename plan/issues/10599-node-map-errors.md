---
id: 10599
title: "Throw CommonJS package map errors at the guest call site"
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
related: [10593, 10595]
---

# Throw CommonJS package map errors at the guest call site

## Implementation Plan

- Keep native map validation for direct lookups and ESM. For Node commands
  record proven CommonJS failures with the importer and request.
- Use the existing miss path to construct fresh errors in the guest.
  Consume invalid configuration once per command in execution order.
- Compare caught errors and uncaught diagnostics on both WASI backends
  with native Node and its unmodified package map tests.

## Result

Both WASI backends passed 20 of the 23 package map subtests with 20
registered commands, up from 14. The parent uses the separate fetch
runtime from PR 10305. Native Node passed all 23. The file still fails
on the generated file URL map, createRequire with a different parent and
the symlinked map. Those child requests remain unregistered.
