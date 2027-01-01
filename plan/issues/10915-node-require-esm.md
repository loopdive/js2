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

The runner uses an import-defer loader for an ES module that a CommonJS
edge can reach. The loader returns the existing namespace or the explicit
module.exports export. It shares the compiler's interop and evaluation code.
A direct load owns a CommonJS record. Eviction drops that record only.
A graph that suspends at top level gets Node's asynchronous module error
instead of starting its dependencies. Both spellings of the option use
the same boolean option parser.

The three new checks passed, including execution on native Node and in
prepared Wasm. Fifteen existing checks for flags, files and linking passed.
The original Node cache tests in both entry modes, the explicit __esModule
test and the instantiation test all failed or were refused on the parent
and passed with the loader. Of 138 ES entry graphs, 134 stayed identical.
Two acquired loaders and two lost only the option warning. Twenty control
programs and their diagnostics stayed byte-identical. See the pull request
for the larger selection and remaining gaps.
