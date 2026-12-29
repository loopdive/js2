---
id: 10439
title: "Run CommonJS entries with an early return in Node's module wrapper"
status: done
completed: 2026-12-29
assignee: ttraenkler/codex
created: 2026-12-29
updated: 2026-12-29
priority: high
horizon: m
feasibility: medium
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [8815, 10436]
---

# CommonJS entry returns

The public Node v24.24.0 run 52296225945 reported a return outside a
function for 21 bundled tests of each js2 target. At `0df847d8882579`
a CommonJS command that returns inside a try block even loads a later
dependency before it runs the try. Node prints the return expression and
the finally block, then stops without loading that dependency.

## Implementation Plan

- Share the return check in `src/resolve/cjs-load-order.ts` with
  `CjsLoaderGraph.loadNew`. Route entries that require a function body
  through the existing CommonJS loader and export facade. Leave normal
  entries on their current path. Keep the early error for ES modules.
- Compare Node and WASI on side effects, finalizers, lazy requires and
  exports. Check nested functions, classes and the command-line hashbang.
- Rebuild the 21 test bundles and inspect the resolved module graphs.
  Distinguish wrapper placement from end-to-end execution. Measure the
  resolver cost for entries that keep their existing output.

## Result

The loader uses the shared return analysis on source files. A CommonJS
entry that can return now uses the same loader and export facade as a
dependency. A normal entry still exposes its declarations at module scope.
If rewriting leaves the source unchanged, the resolver skips both scans
for newly introduced imports. For 100 declarations and for 100 functions
with nested returns, the program graphs matched the baseline. Median
resolution times across 60 warmed batches went from 0.195 to 0.181 ms
and from 0.641 to 0.642 ms, respectively.

- All 131 tests in the loader graph, entry members, virtual paths and
  entry return suites passed. WasmGC and linear WASI matched Node on a
  hashbang command with a conditional return in a try/finally. A standalone
  module kept its exported function despite returning a different value.
- Rebuilt all 21 bundles from Node v24.24.0. The baseline graphs each
  reproduced the published return location. Node's ES module parser
  accepted all 21 updated graphs. This only tests the syntax barrier.
- With the pending builtin and guest path changes, the child branch of
  `parallel/test-fs-syncwritestream.js` compiled and ran under WasmGC with
  the same JSON and exit status as Node. The parent still needs
  `process.execPath` before it can spawn a child.
