---
id: 10555
title: "Link computed CommonJS requests against guest paths at run time"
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
related: [8815, 10257, 10422, 10547, 10552]
---

# Computed CommonJS requests

An expression naming a file can use the current directory, require.resolve
or a path builder exported by another CommonJS module. Literal imports
alone do not discover the target. For example, several original Node tests
pass a path helper's result directly to require.

## Implementation Plan

- Discover candidate names from the source without executing it or
  enumerating unrelated files. Keep the actual argument evaluation and
  dispatch on its run-time value. Unknown values must remain unsupported.
- Use the existing resolver, loaders, module cache and cycle handling.
  Preserve guest boundaries and avoid leaking host filenames.
- Share analysis with the Node test graph. Exercise original tests,
  delayed loads, shadowing, mutations, extra arguments, and directory
  resolution against Node, WasmGC, Linear and workerd.

## Implementation

- Share a bounded string analysis between the command linker and the Node
  test runner. Path helpers are inspected as syntax without running user
  code. A request can have up to 64 candidates, with 256 analysis steps.
- Rebase guest paths without dropping directory markers. Both computed
  and literal requests go through Node's file and package lookup. Rewrite
  only the callee and let the existing lazy loaders own cache identity,
  cycles, parent links, JSON parsing and errors.
- Preserve the existing refusal for an unbounded request. A builder can
  be replaced after linking. If it produces an unexpected name, the
  command exits with a diagnostic before it can load a guessed module.
  Loading new source from an arbitrary runtime path remains open.

## Verification

The Node test runner now passes these five original tests from Node
24.24.0 at 5ce7963b998f5e944b6f18def1dbe23e7e2e164d. Previously the
first four failed to link and the last failed inside the timer.

- `parallel/test-require-extensions-main.js`
- `parallel/test-require-extensions-same-filename-as-dir.js`
- `parallel/test-require-extensions-same-filename-as-dir-trailing-slash.js`
- `parallel/test-require-extension-over-directory.js`
- `parallel/test-delayed-require.js`

Native Node, WASI WasmGC and Linear agree on dynamic paths, cache eviction,
the entry cycle, extra argument effects and a created require in an ES module.
A static control program emitted byte-identical Wasm on both targets. With
the compact HTTP loader from issue 10545, both workerd builds matched Node
on all 17 requests, including alternating handlers with independent state.

Regression coverage for computed requests and argument effects in computed.cjs lives in `tests/issue-10547-commonjs-cache.test.ts`.
