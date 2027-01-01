---
id: 10843
title: "Reject dynamic Node imports on static dependency resolution failure"
status: in-progress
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
