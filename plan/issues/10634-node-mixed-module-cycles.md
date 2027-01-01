---
id: 10634
title: "Detect cycles across synchronous require and ES imports in WASI"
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
related: [10620, 10628, 10630]
---

# Mixed module cycles

## Implementation Plan

- Compare both import orders with the cycle fixtures of the pinned Node version.
- Distinguish an ES job already under evaluation from a legal back edge
  during linking, and a running CommonJS wrapper from a synthetic cache entry.
- Test cache cleanup, resolution without loading, and successful cycles
  entirely within each module system.

## Implementation

When guest ES jobs are enabled the generated cache registry also holds
a weak map of wrappers on the stack. A running CommonJS wrapper has a
null marker. The loader for a required ES module installs a function that
rejects a circular require using the first parent. A finally block clears
the marker on return and on failure. Replacing a record in require.cache
does not transfer its execution state to the replacement.

An ES job records evaluation separately from linking. Pending back edges
within the same ES graph are allowed. A new graph that imports an
evaluating job through require reports the offending import and importer.
The error constructor comes from the pinned Node library. Data and builtin
jobs have separate helpers so this check stays in the shared resolver.

## Evidence and limits

Node 24.24.0 served as the oracle for 24 entry and load-order combinations
from five original fixture directories under test/fixtures/es-modules.
Both Wasm targets went from 1 to 24 exact matches. The comparison includes
the error class, code, message and caller after normalizing the guest root.
Five additional test files use Node's common helpers with a separate
Fetch integration. This work concerns registered guest modules and does
not establish full Node compatibility or cover every asynchronous race.
