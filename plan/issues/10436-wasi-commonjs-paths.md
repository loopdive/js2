---
id: 10436
title: "Supply CommonJS filenames and relative resolution to WASI commands"
status: done
assignee: ttraenkler/codex
created: 2026-12-29
updated: 2026-12-29
completed: 2026-12-29
priority: high
horizon: m
feasibility: medium
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10257, 10286, 10429, 10432, 10434]
---

# CommonJS paths in a WASI command

The Node v24.24.0 test `parallel/test-buffer-slice.js` reaches
`path.resolve(__dirname, "..")` in the bundled temporary-directory helper
once its built-ins load. The WASI command then throws a ReferenceError.
At `becc07b8151bcb` the resolver leaves that identifier untouched.

## Implementation Plan

- Reuse the virtual project root and the scoped CommonJS wrapper edits.
  WASI resolves relative paths from the guest root. A lookup alone must
  neither evaluate its target nor include it in the module graph.
- Compare entry, nested and shorthand reads with Node. Cover shadowing,
  escaped identifiers, browser and ES modules, and targets outside the
  project. Retain the private filesystem tests.
- Compare resolution cost and run the actual bundled test with the
  three built-in fixes. Record the observed exit status.

## Results on 2026-12-29

The loader delegates paths to `projectGuestPaths` in
`src/resolve/keyed-project-graph.ts`. It reuses `projectGuestFilename`
and the existing scoped edits. No root lookup runs for a file with
no possible path reference. Relative resolution stays inside the
project before and after canonicalization.

All 114 tests in the loader graph, private paths and WASI paths suites
passed. The two command targets printed the expected Node paths after
mapping the fixture directory to `/`. In 30 alternating batches against
`becc07b8151bcb`, the median resolution time of the plain entry went
from 0.578 to 0.568 ms, the private fixture from 1.322 to 1.263 ms and
the bundled test from 35.05 to 34.99 ms.

With #10429, #10432 and #10434 in a local integration build, the bundled
Buffer slice test reached exit 0 on WasmGC (12,015,536 bytes). Both
replays under Node v24.24.0 and both native runs exited 0 without a skip.
The guest root exposed just the test directory. This is one local test.
