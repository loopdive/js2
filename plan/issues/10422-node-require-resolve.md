---
id: 10422
title: "Resolve CommonJS filenames and preserve the exports seen by Node ES imports"
status: done
assignee: ttraenkler/codex
created: 2026-12-28
updated: 2026-12-29
completed: 2026-12-29
priority: high
horizon: m
feasibility: hard
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10409, 10257]
---

# Resolve CommonJS filenames and preserve exports for ES imports

At `19f5198b02546c` the unchanged Node v24.24.0 test
`es-module/test-esm-snapshot.mjs` failed in standalone WasmGC.
Its CommonJS fixture resolves a path, requires the file and replaces
its exports through the cache. Native Node still imports the value
the module exported when its body finished.

## Implementation Plan

- Extend `sourceFacts` and `collectRequests` in the Node test runner.
  Use Node's resolver for literal requests within the checkout and
  preserve built-in prefixes. A path lookup must never compile or load
  the target. Leave uncertain lookups visible in the verdict.
- Give the Node library's `makeRequire` the lookup results for its own file.
  Keep the original export with its module instance for the ES loader.
  Normal requires must keep reading the current cache entry.
- Pre-create the unloaded modules that Node's ES loader puts in
  `require.cache`. In `commonJsFacade`, expose the original value as
  both `default` and `"module.exports"` for Node's CommonJS namespaces.
  Leave built-ins and the general compiler's facades unchanged.
- Compare cache replacement, mutation, resolution without evaluation,
  built-ins, aliases and unsupported calls with native Node. Rebuild the
  generated library and run the unchanged Node fixture on WasmGC.

## Results

The unmodified snapshot test passed at `8cc448ff7a9756`. Of 18 selected
Node v24.24.0 tests, 16 passed on WasmGC and all 18 on Node. The two
outstanding files require `process.report` and `process.memoryUsage`.
This sample is separate from the runtimes.js.org suite.

The follow-up checks a cached child's identity before reusing its index.
The five resolver tests passed, including edits to the cache and child
list, and cleanup when a module throws.
