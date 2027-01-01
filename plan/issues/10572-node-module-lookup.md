---
id: 10572
title: "Link Node's module registry and CommonJS lookup paths"
status: done
completed: 2026-12-30
assignee: ttraenkler/codex
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: hard
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10409, 10422, 10547, 10568]
# Generated from the pinned Node library with module.js and the modules binding.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# Node module metadata and resolution

## Implementation Plan

- Compile the pinned Node `lib/module.js` with its dependencies and register it
  in the shipped library. Keep unsupported cache and package-reader operations
  visible to the caller.
- Use the target's public module names and prefix rules to distinguish builtin
  identity from the set of linked implementations. Support the POSIX lookup
  paths and guest environment used by the command and script loader.
- Reuse the same directory links for CommonJS and created require calls. Look
  up a changed search list in its runtime order. Stop at an unlinked base.
- Check original Node tests in a clean checkout. An enclosing installation of
  the npm package `three` changes the result of the original lookup fixture
  even on native Node. Compare the public module APIs on both WASI backends.

## Verification

Native Node v24.24.0 and the compiled runner passed these original files from
`test/parallel` at Node revision `5ce7963b998f5e944b6f18def1dbe23e7e2e164d`.

- `test-require-resolve.js`
- `test-require-dot.js`
- `test-module-builtin.js`
- `test-module-isBuiltin.js`
- `test-module-globalpaths-nodepath.js`
- `test-module-nodemodulepaths.js`
- `test-require-resolve-invalid-paths.js`
- `test-require-resolve-opts-paths-relative.js`

The first run of the directory test exposed a host-loader spelling change.
With tsx, the error for a missing final dot segment can contain an extra
slash. The resolver accepts that spelling only for dot segments with the
same caller and error code. The original test passed on rerun.

The mixed ESM and CommonJS comparison passed on both WASI backends. The
persistent workerd check with the separate HTTP loader from #10545 matched
28 requests against Node on each backend. Registry membership does not
guarantee that a builtin implementation can be linked. Runtime-created files,
unbounded names and native compile-cache operations remain out of scope.
