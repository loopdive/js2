---
id: 10432
title: "Link CommonJS projects to the existing worker_threads implementation"
status: done
completed: 2026-12-29
assignee: ttraenkler/codex
created: 2026-12-29
updated: 2026-12-29
priority: high
horizon: m
feasibility: medium
task_type: bugfix
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10123, 10429]
---

# Link CommonJS projects to worker_threads

After the WASI import repair, the bundled Node v24.24.0 Buffer slice
test compiled and stopped at a nested require of `worker_threads`.

## Implementation Plan

- Inspect the CommonJS graph before `threadedSource`. Preserve the two
  builtin spellings in commands for the worker pass to handle.
- Reuse the thread host contract and the library of `worker-programs.ts`.
  Keep the evaluation order of nested requires and pass the same object
  to bare and prefixed requests. Preserve lexical shadowing.
- Test file-based CommonJS entry and dependency loads, thread discovery,
  standalone behavior and a real WASI command. Compare with Node.
  Run the bundled Buffer test with the separate WASI import change.

## Result

The resolver and worker pass share one predicate for both builtin names.
The worker pass supplies a hoisted loader that returns its existing library
object. A local require no longer suppresses unrelated static imports.

The three new tests and six existing discovery tests passed. A compiled
command and Node printed the same main thread state and received 42 from
a child. The direct ES and CommonJS discovery probes kept identical output
and took 48.4 and 64.3 µs per call compared with 49.2 and 80.8 µs on main
(medians of 31 alternating batches of 100).

Combined with the WASI import repair, the bundled Buffer test now reaches
the require of `child_process`, which is still missing at runtime.
