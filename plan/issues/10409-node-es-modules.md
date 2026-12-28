---
id: 10409
title: "Link ES modules to Node's built-ins and CommonJS files in the standalone runner"
status: in-progress
assignee: ttraenkler/codex
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: m
feasibility: hard
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [8549, 8802, 9551, 10373, 10396]
---

# ES modules on the compiled Node library

In a run of the pinned Node v24.24.0 tests on 2026-12-28, 82 ES
modules for copying files stopped before compilation. The first
unavailable import was `module` in `test/common/index.mjs`. The graph
also ruled out all the built-ins required by the CommonJS files.
The compiler already tracks calls of `createRequire(import.meta.url)`.
The CommonJS runner already has the source of Node, the private file
system and a cache of loaded modules.

## Implementation Plan

- Measure the original ES graphs, including the modules they require,
  with the pinned Node checkout. Use the CommonJS startup and Web Crypto
  changes in [the startup PR](https://github.com/loopdive/js2/pull/10173).
- Extend `scripts/node-tests/source-facts.mts` and `graph.mts` to distinguish
  static links, local require calls and dynamic imports. Reuse
  `CreatedRequire` and the compiler's CommonJS export analysis.
- Connect ES imports to the same Node library, globals, arguments, file
  contents and module cache as CommonJS in `scripts/node-lib/`. Keep
  unmodified ES source on the compiler's module path. Check import
  resolution and export names before counting a clean finish.
- Exercise the Prepared compiler on a stored library and on a fresh
  build. Keep the end of the program observable, including failures from
  asynchronous work and exit listeners. Preserve refusal or uncertainty
  for unsupported requests, even when user code catches an error.
- Compare real compiled runs with Node and include negative controls for
  missing exports and modules, invalid paths, skipped assertions and
  late failures. Run the runner and loader suites. Record measured results
  and remaining gaps separately from any JavaScript VM experiments.
