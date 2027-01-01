---
id: 10593
title: "Link Node package maps for CommonJS and ES dependencies on WASI"
status: in-progress
assignee: ttraenkler/codex
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10572, 10591]
---

# Link Node package maps for CommonJS and ES dependencies on WASI

## Implementation Plan

- Use the build host's Node loader in an isolated worker for
  `--experimental-package-map`. Only resolve filenames. Keep the
  compiler's own dependencies and the guest independent of the flag.
- Share importer identity and caching between static imports, require
  and require.resolve. Preserve the edge kind and Node diagnostics.
- Compare direct entries using the pinned fixtures against Node and run
  both command backends. Count the original parent separately. It also
  needs child evaluation with its own working directory and arguments.

## Result

The native Node loader resolves package requests in a separate worker at
build time. Both WASI backends linked conditional exports, a subpath, a
transitive ES import, two versions of one dependency and a nested package
with a different dependency list. A CommonJS command requiring an ES file
now uses the existing namespace loader. Map configuration errors stop the
build. Undeclared CommonJS dependencies produce a guest MODULE_NOT_FOUND.

The original parent still requires a child invocation with `-e` and `cwd`.
