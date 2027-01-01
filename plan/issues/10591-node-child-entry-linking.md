---
id: 10591
title: "Link separate CommonJS child entries for Node tests on WASI"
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
layer-budget-allow-built-ins:
  count: 6
  reason: "2027-01-01: The shared environment reader must consume the optional total memory field once without exposing it through the small process module."
sprint: current
related: [10445, 10537, 10586]
---

# Link separate CommonJS child entries for Node tests on WASI

## Implementation Plan

- Integrate the synchronous child entry lookup from the pending named
  program work in #10537. Keep the table in the parent and take a snapshot
  of each entry. The embedder supplies the bytes and guest path.
- Compile a Node test and its declared child entries against the same
  project root. Pair the two backends separately. Keep the standalone
  test runner's verdict distinct from the WASI result.
- Exercise the original invalid package main test. Compare with Node,
  with the entry withheld, and with a child returning an error.
