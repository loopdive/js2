---
id: 10547
title: "Share a mutable CommonJS module cache across WASI files"
status: done
completed: 2026-12-30
assignee: ttraenkler/codex
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: m
feasibility: hard
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [8815, 10422, 10436, 10482, 10519]
---

# CommonJS cache in a WASI command

The original Node v24.24.0 test parallel/test-require-cache.js assigns
records under a resolved filename and a bare builtin name, then requires
both through block-local constants. The project loader stores each loaded
value privately. It cannot observe changes made through require.cache.

## Implementation Plan

- Reuse the project's scope analysis, guest paths, module loaders and
  cycle links. Recognize proven constant requests without suppressing a
  temporal dead zone, a changed binding or argument effects.
- Only a command that accesses the cache needs a shared guest table.
  Register each file before its body. Support replacement, deletion,
  JSON, cycles and removal on throw. A node: request must bypass a
  cached builtin. Leave unrelated graphs alone.
- Exercise mixed imports, scope, paths, aliases and reload against Node.
  Run the original test with the nested project support from the fetch
  branch and check both backends. Compare an unobserved project as well.

## Result

WASI commands share a private, null-prototype cache when a wrapper or
a locally created require reads it. JavaScript and JSON use the same
module record lifecycle. Builtins check bare names and bypass the cache
for explicit node: requests. The compiler and Node runner share the
constant request analysis. Created require and CommonJS wrappers reuse
the same edits for paths and cache reads.

The original Node v24.24.0 test parallel/test-require-cache.js ran with
the nested test root and memory input from PR 10305. Both WasmGC and
Linear originally exited 1 with ReferenceError: require is not defined.
With the cache change both exited 0. The native reference exited 0.
The final restriction to keep private filesystem lookup rules unchanged
left the compiler input of that test byte-identical.

With the compact HTTP loader of task 10545, workerd 2026-12-23 with
no_nodejs_compat served six requests on each backend. The response
bodies matched native Node after guest-root normalization. Replacing the
handler persisted across requests and deleting it restarted its counter.
Both modules imported only wasi_snapshot_preview1.

The control program with no cache observation emitted identical Wasm
before and after on both backends (440540 and 662577 bytes).
A 17-file graph with no cache reads resolved to the identical program.
An initial 25-pair wall-time comparison was noisy. With both compiler
import orders, 50 alternating pairs of 50 resolutions gave a median
after/before ratio of 1.002 for thread CPU and 0.985 for elapsed time.
The sample does not establish a speed change. A cache observer pays
for a second graph pass and a mutable table. These measurements do
not describe HTTP latency.

All 140 tests across seven relevant test files passed. Type checking,
lint, LOC and function budgets, the compiler boundary inventory and the
other targeted gates passed. No Test262 or full Node pass is claimed.

Dynamic names still require available graph edges. Full Node module
discovery at runtime and all Module fields are out of scope here.
