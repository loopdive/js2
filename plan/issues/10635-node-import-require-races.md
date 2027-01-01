---
id: 10635
title: "Share in-flight dynamic imports with synchronous require in WASI"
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
related: [10628, 10630, 10634]
---

# Concurrent ES imports and require

## Implementation Plan

- Link imports immediately. Use Node's graph traversal to distinguish
  a pending import from an evaluating or asynchronous module.
- Check direct and indirect dependencies, independent requests and
  different URL identities against the pinned runtime.
- Exercise the original Node race test with the dual-package fixture.

## Implementation

The guest records a linked job before returning from import(). Each root
shares one asynchronous instantiation with other callers. A traversal
uses Node's SafePromiseAllReturnVoid to visit dependencies and marks the
whole graph available to require when the traversal completes. A request
for a pending module uses Node's ERR_REQUIRE_ESM_RACE_CONDITION factory.
A synchronous graph can still instantiate a pending dependency.

The per-loader ResolveCache from Node's ES module map stores successful
resolutions separately from the namespace cache. A missing relative JSON
file mentioned in a dynamic import can be supplied later by the guest.
The compiler still reports missing JSON during static resolution.

## Evidence and limits

Against Node 24.24.0, both standalone and linear went from 43 to 75 exact
matches out of 75. These include the import-require-cycle fixture, direct
and transitive dependencies, top-level await, independent loads, file URL
identity and duplicate requests. The comparison varies the number of
microtask turns before require and normalizes temporary directory names.
This covers registered guest sources. It does not measure overall Node
compatibility or unrestricted loading of new JavaScript.
