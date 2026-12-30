---
id: 10552
title: "Track CommonJS module parents, children and missing request stacks"
status: done
completed: 2026-12-30
assignee: ttraenkler/codex
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
task_type: bugfix
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [8815, 10422, 10519, 10547, 10551]
---

# CommonJS parent chain

Node records the first parent on a loaded module. Each importer tracks its
own children, including cached modules. A failed lookup starts a fresh
requireStack at the calling module and follows the first parents, even if a
different file is now calling an exported function.

## Implementation Plan

- Carry the owner through CommonJS loaders, JSON, cycles and createRequire.
  Keep each record alive across eviction while its exports can still run.
- Use this relationship for missing module errors in the compiler and
  the Node test runner. Keep unsupported targets visible to the runner.
- Compare Node, WasmGC and Linear, including failed evaluation, repeated
  loads and delayed calls. Check the output of ordinary programs.

## Result

WASI commands opt into shared records on a scoped cache, parent or child
read, or a proven missing lookup. Each wrapper keeps its own record. A
cycle passes that record through the loader indirection. A cached hit adds
the child only if it is absent. Failed evaluation removes that edge. The
registry constructs the records, so JavaScript and JSON use the same
non-enumerable parent accessor without repeating initialization in each file.
This also avoids making a property descriptor look like an HTTP stream read.

The resolver keeps external names, native addons and package access errors
distinct from a proven miss. The guest builds the message and array together
from first parents at the time of failure. The project runner reuses that
generator and emits DEP0144 for public parent reads and writes with
--pending-deprecation.

- Five direct programs matched Node v24.24.0 on WasmGC and Linear. They
  exercised delayed calls, cache eviction, cycles, JSON, a failed load,
  a catch around the entry's missing require, and createRequire from ESM.
- Six unchanged upstream Node tests passed with no missing, conditional
  or unverified entries in the project runner. These were test-require-cache,
  test-require-process, test-require-node-prefix, test-require-nul and both
  test-module-parent deprecation tests.
- With the compact HTTP loader from the separate HTTP change, 14 requests
  per backend matched the Node server in workerd after root normalization.
  The tests cover the original and new chains across eviction. The server
  imports only wasi_snapshot_preview1.
- The two control binaries were byte identical to the cache and errors
  baseline. The median paired thread CPU change across 50 pairs of 50
  resolutions of the same 17-file graph was +0.5%, with high run-to-run
  variation.

Arbitrary runtime discovery, native addons and general resolver options
remain outside these checks. Multiple createRequire calls in the same ES
file currently share its synthetic record. The test runner implements its
own parent property and does not model the full Module prototype.

Regression coverage for parent chains and cache eviction in parents.cjs lives in `tests/issue-10547-commonjs-cache.test.ts`.
