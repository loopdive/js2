---
id: 10989
title: "Expose Node's process configuration and release metadata for the guest build"
status: done
completed: 2027-01-01
assignee: ttraenkler/codex
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
task_type: bugfix
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10987, 10983, 10373]
---

# Process configuration and version metadata

## Implementation Plan

- Compare process.config, process.release and process.versions with
  Node v24.24.0 on Linux x64 and inspect what the guest actually provides.
  Record missing configuration reads across the pinned official test
  graphs before and after the change on fa4f755c4f21.
- Update scripts/node-lib/runtime/process.js. Freeze the configuration
  and its nested objects, use Node's descriptors for build metadata,
  share the guest ABI and version across the fields derived from them,
  and keep the OpenSSL version conditional on crypto availability.
  Report guest feature flags without claiming unavailable dependencies.
- Test the generated library with and without crypto. Regenerate it
  with scripts/build-node-library.mts and check the pinned output.
  Compare unmodified Node tests on native Node and WasmGC, reporting
  skips, missing dependencies and execution results separately.

## Result

The shipped runtime has one source for the module ABI and one for the
release version. The version and release objects remain extensible with
read-only fields. The nested configuration is frozen, and only programs
with crypto advertise the OpenSSL 3.5.10 API.

Compared the 4,724 in-scope Node v24.24.0 test graphs before and after.
293 files lost unknown configuration accesses, including 265 that read
node_shared_openssl. 269 now have no unverified references or missing
required modules. The ten graph errors and all missing module lists
were unchanged. This is a static comparison.

A separate WasmGC program matched Linux x64 Node v24.24.0 on all 30
shared observations including property descriptors and refused writes.
One further row differed as intended for the guest build. It has no
NODE_OPTIONS support, code cache, snapshot, ICU, Amaro or shareable
builtins. The configuration is partial.

The two regressions failed on the parent. All 40 project tests passed
across the new tests, binding controls, startup options and WASI process
tests. The pinned rebuild check, type checks and formatting passed.

Of ten unmodified Node tests on WasmGC, eight passed, including
test-process-release, test-crypto-hash and test-crypto-hash-stream-pipe.
test-crypto-classes failed at the missing DiffieHellman binding.
test-process-config reached the skip for a missing config.gypi after
its write protection check. The runner counts that skip as a failure.
Native Node v24.24.0 passed nine and reported the same skip.
