---
id: 10630
title: "Link createRequire and embedded module URLs for WASI copies"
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
related: [10624, 10628]
---

# Module URLs in WASI

## Implementation Plan

- Wire Node's createRequire into the existing guest package resolver and
  module cache. Resolve addresses from the URL of the importing copy.
- Compile embedded JavaScript dependencies through the same guest ES
  module factories. Preserve URL identity, attributes and errors.
- Compare both import orders with Node's original require-module tests
  and check normal and failed lookups on both Wasm targets.

## Implementation

Use the pinned Node implementations of createRequire, createRequireFromPath
and Module._resolveLookupPaths. The synthetic parent starts searches at
the guest URL and shares the existing require cache. In the linked graph
remove a consumed creator import when no other use needs it.

Register embedded JavaScript through the same module factories and job
registry as file URLs. The build collects literal and bounded computed
requests. A URL fragment selects a separate job for the same source.
Node's MIME and import attribute checks run at import time. JSON remains
data. The CommonJS export lexer keeps lone surrogates out of named ES
exports while the object retains all its own properties.

The WASI Node test launcher supplies the same physical memory value as
the standalone test runner. The existing OS binding reads it at launch.
Scripts and workers inherit it separately from the mutable guest
environment. The compiled image contains no machine-specific memory size.

## Checks and boundaries

The initial dynamic-import-1 run failed on both targets when node:module
did not export createRequire. After linking the creator, Node's export
fixture exposed the surrogate discrepancy. The graph suite covers those
export names and use of createRequire inside an ES package. Both load
orders then reached the enoughTestMem getter in Node's common helpers,
which previously failed on the missing os.getTotalMem binding.

The guest needs a registered body for JavaScript loaded at runtime.
The URL collector is finite. Neither general evaluation of strings nor
arbitrary new JavaScript modules are enabled. The original Node test
harness needs the separate Fetch integration for its common helpers.

All 84 loader graph tests passed. A standalone comparison with Node 24.24.0
matched all 31 observations on each backend, including paths, builtin
aliases, cache identity, computed URLs, attributes and errors. No full
Node census or Test262 run was made for this change.
