---
id: 10628
title: "Share dynamic imports and require across WASI module copies"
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
related: [10620, 10624]
---

# Import modules from the WASI filesystem

## Implementation Plan

- Keep linked imports in the project graph. Resolve imports of registered
  copies from the importing file's guest URL with Node's import conditions.
- Share the URL cache with require and static imports. Preserve the ES
  namespace even when require exposes a different value.
- Test both load orders against Node 24 and cover failed evaluation,
  asynchronous dependencies, import attributes and concurrent requests.

## Implementation

Only the import callee changes. Registered templates use their new file URL
and share the existing job registry with synchronous require and static
imports. Project CommonJS files retain linked literal imports. A project
without registered copies keeps the original module graph.

The linker can suspend a parent after publishing live bindings so that
an asynchronous child can see hoisted exports through a cycle. Concurrent
imports wait for the same evaluation. A sync load checks the graph before
entry and uses the pinned Node error formatter with the same parent walk
as other require errors. The synthetic __esModule facade lives for one
CommonJS cache entry. The ES namespace survives eviction.

## Checks and boundaries

The initial build could not import load.mjs in Node's dynamic-import-3
test. Both load orders now run on Standalone and Linear with the separate
Fetch integration used for Node's common helpers. Only registered JavaScript
bodies can execute in the guest. The experiment does not enable arbitrary
data URL modules or the diagnostic flag --experimental-print-required-tla.
The targeted comparisons do not constitute a Node or Test262 census.
