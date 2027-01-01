---
id: 10966
title: "Trace statically linked CommonJS loads in Node commands"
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
related: [10962]
---

# Trace linked require calls

## Implementation Plan

- Compare Node v24.24.0 with both WASI backends. At 62c50229628d a
  CommonJS command subscribed to module.require, loaded a builtin twice,
  caught a missing file and unsubscribed. Node observed seven events.
  Both compiled commands reported zero.
- Detect the diagnostics channel in the CommonJS graph, including ES
  imports and registered guest files. Reuse its cache pass for parent
  records. Keep ordinary programs on their existing direct loader calls.
- In cjs-module-loader.ts use the existing bounded require dispatcher for
  observed loads. Preserve argument effects, load order, error identity,
  mutable caches and untraced resolve operations. Use one traceSync
  implementation for prepared, registered and linked callers.
- Verify the original probe and mixed nested callers on both backends.
  Cover the direct command entry, createRequire, cache hits, subscription
  changes and named failures. Compare unobserved output against the parent.

## Verification

The native Node v24.24.0 probe and both WASI backends now agree on all
seven events. The probe checks the result, parent filename, error object
and unsubscription. The working WasmGC image uses 2,598,206 bytes and
the linear image 4,487,349 bytes. The parent omitted the events and
used 2,350,127 and 3,980,303 bytes respectively. Keeping early builtin
reads direct in a single command avoids including all process streams.

A control with a child module, require.cache, require.resolve and node:path
produced byte-identical WasmGC and linear images on both revisions.

All five tests in tests/issue-10962-node-require-tracing.test.ts pass.
They compare native execution with both WASI images for linked modules,
registered files, a single command and createRequire. Twelve adjacent
browser, module hook and guest loader tests and pnpm run typecheck pass.
An extra strict TypeScript check of the test helpers reports the same
five diagnostics as the parent. These checks do not measure the full
Node test suite.
