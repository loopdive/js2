---
id: 10843
title: "Reject dynamic Node imports on static dependency resolution failure"
status: done
completed: 2027-01-01
assignee: ttraenkler/codex
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
task_type: fix
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10580, 10830]
---

# Static link failures below a dynamic import

## Implementation Plan

- Compare test-esm-exports.mjs with Node 24.24.0. In an instrumented copy,
  callback 100 was missing. The import of pkgexports/resolve-self-invalid
  fulfilled with an empty namespace despite an invalid static package
  self-reference. The original test fails on both WASI backends.
- In CjsLoaderGraph.linkImports and NodeDynamicImports keep proven Node
  resolution errors on static ES edges. Route failing dynamic roots through
  the existing import rejection mechanism before evaluating any dependency.
  Preserve guest filenames, attributes and the original error class.
- Exercise re-exports, cycles, lazy CommonJS and independent imports. Run
  the unmodified upstream test on both backends and native Node. Compare
  resolver output and timing on unaffected graphs.

## Result

Static package-map startup and dynamic module linking now use the same
cycle-safe walk over eager ES dependencies. Proven resolution failures
reject the affected dynamic roots through the existing import helper. The
next graph pass omits modules reached only via those roots. CommonJS calls
and nested dynamic imports retain their own evaluation boundaries.

At Node v24.24.0 (5ce7963b998f5e944b6f18def1dbe23e7e2e164d), the original
test-esm-exports.mjs exits 0 natively and now also on standalone and linear
WASI. The failing self-reference no longer produces an empty namespace.
The separate standalone survey did not run as part of this change.

Two focused cases failed before the fix. All three now pass, covering
cyclic re-exports, failure before evaluation, shared targets, repeated
requests, attributes, package imports and CommonJS laziness. All 34 cases
in the five selected suites passed across Node 24 and 25, which exercise
opposite package-map capability checks.

All 18 control projects kept identical program and failure hashes.
The median of four batch medians was 8.25 ms before and 8.28 ms after
(80 alternating thread CPU samples per version after 16 warmups each).
This measures successful resolution under concurrent load. A graph with
a proven dependency rejection needs another linking pass.
