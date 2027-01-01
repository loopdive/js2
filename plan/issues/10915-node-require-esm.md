---
id: 10915
title: "Link synchronous ES modules through the prepared Node require cache"
status: done
completed: 2027-01-01
assignee: ttraenkler/codex
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: hard
task_type: feature
area: testing
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10907, 10409, 9336]
---

# Synchronous ES modules for Node callers

## Implementation Plan

- Establish native and prepared results on the unchanged Node v24.24.0
  cache, interop and instantiation tests. Compare linked programs for
  entries without synchronous ES loads.
- In scripts/node/tests/graph.mts and scripts/node/lib/, distinguish a
  direct require from a static or dynamic import. Reuse the compiler's
  deferred module evaluation, namespace and CommonJS interop helpers.
  Keep a single evaluation and the actual live namespace. Only direct
  require calls enter the CommonJS cache. Do not execute code on the host.
- Honor the Node switch and its experimental alias. Keep unsupported
  links explicit. Test lazy execution, namespace identity, reassignment,
  cache eviction, interop and errors with native Node and prepared Wasm.

## Result

The runner uses the compiler's deferred evaluation and interop loaders.
A direct require creates a CommonJS record for the existing ES namespace
or explicit module.exports export. Deleting the record keeps the evaluation.
The same parsed sources and static dependency traversal serve imports and
requires. Both option spellings use the same boolean option parser.

Of ten native Node v24.24.0 controls the parent refused five and failed
five. The first implementation passed five. Three async graphs needed
the original error formatter from internal/errors, which the compiled
library did not expose by name. Two package re-exports needed import
conditions in the requesting file's package scope. The three async tests
and both loading orders passed in targeted reruns.

Of 138 ES entry graphs, 132 stayed identical. The others involved
synchronous loads, package resolution or the option alias. Twenty
control programs and diagnostics stayed byte-identical.
See the PR for the final run and open limits.
