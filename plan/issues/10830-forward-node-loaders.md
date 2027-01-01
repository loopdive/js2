---
id: 10830
title: "Link bounded Node requests forwarded through exported loaders"
status: in-progress
assignee: ttraenkler/codex
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10555, 10580, 10601, 10637]
---

# Forwarded Node requests

## Implementation Plan

- Compare Node 24.24.0 and both WASI backends on the pinned es-module
  package imports and exports tests. Record which operation stops each run.
- Reuse the consumer graph in src/resolve/node-import-arguments.ts to trace
  finite arguments to exported require, createRequire and import wrappers.
  Keep caller bindings separate from the module that resolves the request.
- In the existing request-value analysis follow bounded loop inputs and
  callback arguments without evaluating application code. Keep computed
  dispatch guarded and preserve the existing bounds.
- Check aliasing, shadowing, request evaluation order, unknown names, package
  conditions and cache identity. Exercise both backends and compare with
  native Node. Check for changes to unrelated graphs and measure resolver cost.
