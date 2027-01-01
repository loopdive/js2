---
id: 10995
title: "Build Node's original Brotli and Zstandard codecs for the standalone runtime"
status: in-progress
assignee: ttraenkler/codex
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: m
feasibility: medium
task_type: feature
area: stdlib
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [9701, 10377, 10993]
loc-budget-allow:
  - src/node-library/generated/node-files.ts
layer-budget-allow-middle:
  count: 3
  reason: "2027-01-01: Register the private codec feature, its provider and its two-number signature. The three closed lists are checked independently."
layer-budget-allow-built-ins:
  count: 3
  reason: "2027-01-01: Add the typed codec key and compiler call to the existing shared engine row. The explicit row type keeps private implementation types out of declaration output."
layer-budget-allow-output:
  count: 4
  reason: "2027-01-01: Redirect a stored function while writing the library. Filtering and skipping imported slots now share one pass. The original bulk copy remains available for an unchanged library."
---

# Node compression

## Implementation Plan

- Extract deps/brotli and deps/zstd straight from the commit in
  scripts/node-tests/pin.json and build a standalone, import-free Wasm
  library with the project's WASI SDK. Retain the upstream licenses.
- Provide streaming creation, configuration, input and output, errors,
  reset and release through a numeric interface suitable for the existing
  core Wasm linker. No JS host codec calls in the guest.
- Compare both directions with native Node v24.24.0, including fragmented
  writes, flushes, malformed inputs and independent streams. Verify the
  produced artifact can run in a program through js2's core linker.
- Wire the verified library into Node's zlib binding and follow the two
  original iterator transform tests through the standalone runner.

## Verification

- `tests/issue-10995-node-codecs.test.ts` checks interoperability with Node,
  error codes, independent handles, private entry points and programs linked
  statically, dynamically and with the linear backend.
- `tests/issue-9701-node-zlib.test.ts` exercises the existing deflate path.
- Rebuild using `third_party/node-codecs/README.md`. A second build produced
  the same generated module and neither build required host imports.

An incremental program split into separately compiled parts cannot yet own
these engines. The part linker currently accepts neither memory nor active
data segments. Reject that combination explicitly when the library calls
the codec. Programs on a single library use a private memory for C.
