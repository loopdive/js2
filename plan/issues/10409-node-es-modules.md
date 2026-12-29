---
id: 10409
title: "Link ES modules to Node's built-ins and CommonJS files in the standalone runner"
status: done
assignee: ttraenkler/codex
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: high
horizon: m
feasibility: hard
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [8549, 8802, 9551, 10373, 10396]
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# ES modules on the compiled Node library

The generated library on `0a252281bbf48e` already has 2,110 lines.
Regeneration replaces the entry and OS binding strings and keeps
the same line count. The size allowance covers this generated table.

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
- The first linked program reached the `enoughTestMem` getter. Supply the
  runner's measured physical memory to the OS binding, include it in the
  run identity and leave it unavailable when no launcher supplied it.
- Compare real compiled runs with Node and include negative controls for
  missing exports and modules, invalid paths, skipped assertions and
  late failures. Run the runner and loader suites. Record measured results
  and remaining gaps separately from any JavaScript VM experiments.

## Linking and limits

Of the 605 `test-*.mjs` files in the pinned `parallel` and `es-module`
directories, 599 mention `common/index.mjs`. Its import of `createRequire`
and the CommonJS call that loads `index.js` now share a single Node instance
with the rest of the test. The ES linker sees the real import edges.
The host resolves file URLs and the original arguments separately so a
symlink in `process.argv[1]` survives canonicalization of `import.meta.url`.
The runner supplies physical memory once per program. It grants no new
host imports to Wasm.

All 82 ES modules in the file-copy selection now resolve every unconditional
request. They still have one conditional request for `internal/test/binding`.
The runtime records an attempted load even if the program catches the
exception or another test brought that module into the shared library.
These are resolution counts, independent of execution results.

This is the standalone runner for Node's own tests. The general CLI and
workerd adapter retain their existing entry paths. The only ES import
from `module` here is a named `createRequire`. Dynamic imports, unverified
metadata, import attributes, queries and fragments are outside this
change. A CommonJS dependency without a strict directive cannot earn a
pass because its wrapper in the ES start module would become strict.

## Verification

The new tests exercise the compiler's Prepared path with a fresh library
and a stored one, including top-level await, live bindings, URL aliases,
CommonJS cache identity, missing exports, conditional loads,
late exceptions and skips. The loader, environment and startup suites
also run against the shared entry functions.

## Original tests on 28 December 2026

The selection below covers ES imports and a few asynchronous files.
The loader at `829bfa1dec616a` refused all 18 at `module`. Native Node
v24.24.0 on Darwin arm64 passed all 18 without skips. The program and
runner sources at `19f5198b02546c`, before the upstream merge, passed
14 in standalone WasmGC. One file failed to link and three failed at
run time. These counts apply only to this selection.

The checkout was `5ce7963b998f5e944b6f18def1dbe23e7e2e164d` from
`pin.json`. The library contained 27 modules. Each test ran in a new
child on Node v25.9.0 with a limit of 6200 MiB and 420 seconds. The
runner reported exceptions from the program's own Wasm exception tag.
As a control, the shebang test with the earlier library stopped at
`internalBinding('os').getTotalMem`. The new library passes that test.

| File under Node's test directory | Wasm result |
| --- | --- |
| `es-module/test-esm-shebang.mjs` | Pass |
| `es-module/test-esm-assert-strict.mjs` | Pass |
| `es-module/test-esm-path-posix.mjs` | Pass |
| `es-module/test-esm-path-win32.mjs` | Pass |
| `es-module/test-esm-util-types.mjs` | Pass |
| `es-module/test-esm-fs-promises.mjs` | Pass |
| `es-module/test-esm-process.mjs` | Missing named export `report` from `process` |
| `es-module/test-esm-snapshot.mjs` | TypeError in a fixture that calls `require.resolve` |
| `es-module/test-esm-basic-imports.mjs` | Pass |
| `es-module/test-esm-encoded-path.mjs` | Pass |
| `es-module/test-esm-recursive-cjs-dependencies.mjs` | Pass |
| `parallel/test-fs-promises-file-handle-readLines.mjs` | Pass |
| `parallel/test-fs-cp-sync-verbatim-symlinks-invalid.mjs` | Pass |
| `parallel/test-fs-cp-promises-options-validation.mjs` | Pass |
| `parallel/test-fs-cp-sync-src-dest-identical-error.mjs` | Expected `ERR_FS_CP_EINVAL` |
| `parallel/test-fs-cp-async-async-filter-function.mjs` | Pass |
| `parallel/test-stream-readable-to-web.mjs` | Missing `process.memoryUsage` |
| `parallel/test-fs-glob-throw.mjs` | Pass |

To repeat the Wasm run, save the first column as one path per line
without markup. Use a fresh output path and the pinned checkout.

```sh
node scripts/node-tests/fetch.mjs
node --import tsx --stack-size=4000 scripts/node-tests/run.mts \
  --files .tmp/es-files.txt --out .tmp/es-run.jsonl \
  --jobs 2 --memory-mb 6200 --timeout-s 420
```
