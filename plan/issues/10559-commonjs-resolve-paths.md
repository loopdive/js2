---
id: 10559
title: "Resolve computed CommonJS filenames and report load failures in the guest"
status: done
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
related: [10422, 10547, 10551, 10552, 10555]
---

# Resolving computed paths and loading files

A dynamic require and a lookup of the same expression can disagree.
An invalid JSON file also needs its filename on the error that reaches
the caller. A missing file differs from an unavailable Node feature.

## Implementation Plan

- Share candidate analysis between require and require.resolve. Keep the
  actual argument expression and the guest path boundary. A lookup alone
  must leave both the file and its dependencies unloaded.
- Report the filename on invalid JSON at load time and keep retry and
  cache behavior consistent across the command and Node test loaders.
- Distinguish genuine lookup misses from unsupported modules and
  incomplete information in the test graph. Exercise the original
  tests and compare both WASI backends with Node and workerd.

## Implementation

- Share Node's exact filename lookup between the command and test graph.
  Treat a miss as a guest error only when Node identifies both the
  specifier and the calling file. Preserve diagnostics for unavailable
  implementations, blocked exports and broken package entry points.
- Use the existing bounded request analysis for one-argument lookups,
  including createRequire and parameters of non-escaping local functions.
  Only rewrite the callee. Resolve guest absolute paths within the project.
  A lookup alone adds no executable module or cache entry.
- Use the same JSON initializer in both loaders. Strip a BOM, report the
  filename on each fresh SyntaxError and leave the cache and children
  unchanged after failure. Skip JSON in the compact HTTP syntax scan.
  Supply computed fixture reads only for regular files in test/fixtures.

## Verification

These unmodified tests failed with the preceding CommonJS changes and
now pass both on Node 24.24.0 and in the test runner with a newly compiled
library at 5ce7963b998f5e944b6f18def1dbe23e7e2e164d.

- `parallel/test-require-empty-main.js`
- `parallel/test-require-json.js`
- `parallel/test-require-invalid-package.js`
- `parallel/test-require-exceptions.js`

With the compact HTTP loader from 10545, both WasmGC and Linear matched
Node on 23 requests to a persistent workerd server with no_nodejs_compat.
A failed JSON load was repeated after a lookup miss and the server kept
its previous state. Unbounded input and custom lookup paths remain open.

Regression coverage for computed resolution without evaluation in dynamic-lookup.cjs lives in `tests/issue-10547-commonjs-cache.test.ts`.
