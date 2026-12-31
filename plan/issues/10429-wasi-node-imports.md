---
id: 10429
title: "Preserve linked Node imports in WASI commands"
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
related: [9287, 9511, 9626, 10012]
---

# Preserve linked Node imports in WASI commands

The [Node benchmark](https://github.com/js-runtimes/js-runtimes.github.io/actions/runs/52296225945/job/161744150030)
reports an unbound `__cjs_dep0` on line 1040 of the bundled
`parallel/test-buffer-slice.js`. Locally that import takes `__cjs_load`
from `fs`. The Node library exports it. The system pass then redirects
the import to a module without the loader.

## Implementation Plan

- Trace the resolved files before and after `joinSystem` on the bundle.
- In `src/ir-option/system-program.ts`, limit system imports to those
  still unbound after Node and project resolution. Check how
  `src/node-library/module-files.ts` selects loaders for narrow reads.
- Test bare and prefixed requests for files and process, named and CommonJS
  imports, independent importers and the small WASI implementation. Check
  that the bundle keeps the correct loader and report its execution separately.
- Measure the import analysis on the same input before and after the change.

## Result

`UseFinder` now consults the checker's module binding before collecting a
system import. A linked file wins in that importer. Type declarations alone
still need an implementation. The small system modules expose the same object
to CommonJS and default imports, adding a loader only where one is requested.
The finder shares the existing member analysis for reads from the call result.

All 667 WasmGC files with the missing `__cjs_dep0` diagnostic in run
`52296225945` reproduced an import from `fs` at the reported line when
rebundled with esbuild 0.28.1 and resolved on `356114aaa116`. This counts
import locations, not passing tests. In the Buffer slice case, the final
resolution now retains the Node file and its loader. The median time of
`systemUse` on this bundle was 2.93 ms before and 2.71 ms after across
three process medians per version on the same machine.

The four regression tests cover a full Node module, per-file resolution,
small module exports and a compiled WASI command with nested requires.
The existing process and files suite passed 13 of 14. Its remaining test
expects a missing module for `node:vm` and gets the unsupported member
`vm.runInThisContext` on both the base revision and the change.
