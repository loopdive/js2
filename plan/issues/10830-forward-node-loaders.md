---
id: 10830
title: "Link bounded Node requests forwarded through exported loaders"
status: done
completed: 2027-01-01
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
- The exports test reaches modules that read module.paths. Reuse the guest
  search directories of require.resolve.paths for these CommonJS records.
- Check aliasing, shadowing, request evaluation order, unknown names, package
  conditions and cache identity. Exercise both backends and compare with
  native Node. Check for changes to unrelated graphs and measure resolver cost.

## Result

The graph now collects unresolved request arguments once for both dynamic
imports and CommonJS. It resolves candidates at the loader definition and
keeps the original runtime argument, validation and cache. Candidate lists
are bounded at 64. Rewritten source versions have separate position maps.
The same guest lookup calculation supplies require.resolve.paths and each
cached module's own paths array. Mutating a record does not relink the graph.

The original Node v24.24.0 tests at 5ce7963b998f5e944b6f18def1dbe23e7e2e164d
both exited 0 on native Node. On WASI the imports graph grew from 9 to 22 files
and test-esm-imports.mjs went from a computed require refusal to exit 0 on
standalone and linear. The exports graph grew from 9 to 45 files. On both
backends test-esm-exports.mjs went from an unsupported computed require to a
mustCall failure (one callback expected once, observed zero times). The
exports case remains failing. These command runs do not update the separate
standalone census.

The regression file covers loader aliases, ordering, conditions, cache
eviction, shadowing, guarded null keys, unsupported inputs and bounds.
An 18-project control set produced identical program and failure hashes.
Alternating the base and candidate across four runs of 80 timed batches
after 16 warmups gave 22.95 and 22.96 ms median thread CPU per batch
(median of the four medians). The ranges overlap under concurrent load.
