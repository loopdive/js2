---
id: 10851
title: "Link dynamic ES requests in the prepared Node test runner"
status: in-progress
assignee: ttraenkler/codex
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
task_type: feature
area: testing
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [8549, 10409, 10580]
---

# Dynamic imports from ES files in the Node survey

## Implementation Plan

- Check the graph of the pinned Node es-module suite. Eight in-scope .mjs
  entries have only one-argument dynamic imports of literal relative URLs
  to .mjs files, yet the collector flags those imports as unverified.
- In sourceFacts use the existing bounded request analysis for ES callers.
  Reuse importedFile and the runner's file graph. In modulesOnNodeLibrary
  preserve file-relative resolution and import.meta, including in cycles.
- Compare native Node and prepared Wasm for lazy ordering, URL aliases,
  computed choices and thrown errors. Keep unknown requests, external
  files and unsupported attributes visible. Verify an intentionally bad
  runtime choice cannot turn into a pass through a caught rejection.
- Repeat the inventory and time graph construction on controls. Keep the
  pinned test sources, verdict criteria and the published counts intact.
