---
id: 10971
title: "Link dynamic builtin imports and trace module.import in Node programs"
status: done
completed: 2027-01-01
assignee: ttraenkler/codex
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
task_type: feature
area: testing
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10962, 10966]
---

# Dynamic ES imports in the Node test runner

## Implementation Plan

- Compare the two original module.import cases and five controls from
  Node v24.24.0 at fb95cccd2b84 and after the change. Inspect individual
  verdicts, unverified requests and missing modules.
- Link dynamic requests for available builtins through the ES facade
  already shared by static importers. Preserve the full namespace and
  canonical identity across bare and node: spellings. Only turn proven
  package lookup misses into guest rejections. Keep unknown requests
  visible in the inventory.
- Reuse the dynamic import dispatcher and Node's own tracePromise. Pass
  the original request and caller URL. Preserve evaluation order, result
  and error identities, subscription changes and asynchronous rejection.
  Only programs with diagnostics_channel need tracing.
- Check the compiled program against native Node for aliases, repeated
  loads, subscription changes and failures. Verify existing loader tests.

- Recheck the older module inventory against both sides of this change.
  Assert linked builtins in both load orders and preserve negative cases
  for absent libraries and unverified import options.

## Results

The pinned Node v24.24.0 runner on fb95cccd2b84 refused both module.import
files before execution. It reported http and does-not-exist as unavailable.
The updated prepared graph passed both files. The paired module.require
files and the three tracing-channel-promise cases (normal, early exit and
error) passed before and after. The resulting 7/7 rows had no unavailable,
conditional or unverified modules. This is a focused selection.

A separate ES program ran in native Node v24.24.0 and in the prepared Wasm
runner with Node's diagnostics_channel. All 13 events agreed for path,
node:path and a missing scoped package, including context identity,
parentURL, namespace identity, errors and unsubscription. The regression
test in tests/issue-10409-node-es-modules.test.ts uses a small observer
for the dispatch arguments. The official files use the original library.

The support here covers the prepared Node runner. Requests with unknown
options, unprovided builtins and unresolved relative imports stay visible.
This does not extend tracing to separate WASI project loaders.

## Inventory regression

The older #8802 inventory suite reported 1/4 failures at fb95cccd2b84
and 2/4 at 44ac4fed6bb0. It expected a supplied path module to go
missing when require reached an ES module or when import used the same
name. The revised 5/5 cases check actual linked entries, keep assert
missing and cluster conditional, and require unknown import options
to remain unverified in both orders. The runtime code is unchanged.
