---
id: 10568
title: "Link CommonJS search paths in WASI commands and the Node test runner"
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
related: [10422, 10547, 10551, 10552, 10555, 10559]
---

# CommonJS search paths

## Implementation Plan

- Separate directory queries from lookups and loads. Link Node's search
  in declared directories without evaluating the target or disclosing
  host paths to the WASI guest.
- Share argument analysis and lookup dispatch between WASI commands
  and the test runner. Preserve argument evaluation and Node errors.
- Model changes of the test working directory within the checkout.
  Compare with pinned Node tests and native Node on both WASI backends.

## Verification

Node v24.24.0 at 5ce7963b998f5e944b6f18def1dbe23e7e2e164d and the compiled
test runner pass the original `parallel/test-require-resolve-invalid-paths.js`
and `parallel/test-require-resolve-opts-paths-relative.js`. Both previously
had unverified uses. The runner also passed the cache, empty main and
exception tests on this revision.

The cache suite compares CommonJS and createRequire entries against Node
on WasmGC and Linear. A nested require of a resolved filename loads the
module only after the lookup. The unchanged static control produces
byte-identical Wasm on each backend. In workerd with the separate #10545
HTTP loader change, both backends match Node on 27 requests each.

Search lists are limited to linked directories. The guest omits machine
specific global search paths. Unbounded requests and changes to an
unlinked directory remain unsupported.

Regression coverage for custom search paths in search.cjs and search.mjs lives in `tests/issue-10547-commonjs-cache.test.ts`.
