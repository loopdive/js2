---
id: 10932
title: "Resolve forwarded CommonJS require calls in the exporting module"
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
related: [10830, 10918, 10915]
---

# Resolve forwarded CommonJS require calls in the exporting module

## Implementation Plan

- Reproduce Node's conditional exports test that imports a fixture's
  require function. Confirm which of the seven package loads are absent.
- Share the command compiler's loader bindings and consumer traversal
  with the test graph. Resolve each request relative to its original
  CommonJS wrapper. Keep resolve-only requests separate from loads.
- Verify forwarding, cycles, lazy evaluation, shadowing and package
  selection with fixtures and compare unchanged Node v24.24.0 tests
  with the parent branch and native Node.

## Result

The runner now follows exported wrapper bindings with the command
compiler's ModuleConsumers and requireFactory. It reuses the parsed
sources, resolves new loads through the conditional request queue and
records lookups without replacing a loadable target. No extra consumer
graph is built for a program that exports no wrapper.

The unchanged Node v24.24.0 test
es-module/test-require-module-conditional-exports-module.js now passes
in prepared standalone Wasm as well as native Node. All seven package
requests resolve from the fixture. The other nine selected ES module
tests have byte-identical linked program inputs and diagnostics compared
with the parent. The same holds for 32 unaffected controls. Five local
fixtures cover re-export, shadowing, repeated discovery through cycles,
ES default import, lookup isolation, package roots and cache identity.

This covers statically identifiable uses of the original CommonJS
wrapper. It does not infer arbitrary runtime module names.
