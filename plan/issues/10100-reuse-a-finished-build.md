---
id: 10100
title: "A build whose program did not change is answered from --cache-dir"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: tooling
goal: performance
related: [9188, 9263, 9580]
assignee: "ttraenkler/claude-recompile"
flat-dir-budget-allow:
  - src/cli-build-store.ts # 2026-12-27 (#10100): beside its siblings cli-function-store.ts and cli-library-store.ts
---

# #10100 — A build whose program did not change is answered from `--cache-dir`

## Problem

`--cache-dir` keeps optimized functions (#9188) and compiled libraries (#9263), but a build of an unchanged program still
analyzes, optimizes and writes everything: Acorn 8.15 takes about 30 s each time.

## Implementation Plan

This is the outermost of three kinds of kept parts: the whole build, then functions after a step, then packages.

- `src/ir-option/build-store.ts`: the store contract and `keptBuild`, the one place that asks it. It lies around
  `compileOnIrPath`, so after a project's files were read: a changed file, or an import that now finds another one, is
  another request, and nothing has to record what was read from disk.
- `src/cli-build-store.ts`: the directory store, on `openCacheDirectory`, which already separates compilers by the
  content of their files. The question holds the program, the options and what else decides about the bytes: the version
  of TypeScript, the content of `wasm-opt`, the switches in the environment, Node's version (its `Math` computes
  constants) and platform, and the names of the shipped libraries where a build may be put on one.
- Not kept: failed builds, and builds with a warning of the optimizer (`optimizer-warning`, a new code of `CompileError`): `wasm-opt` may
  be there, or have time, at the next build.
- With `JS2WASM_VALIDATE_PREPARED=1` the program is compiled anyway and compared, as the function store does.

Acceptance: the second build writes the same files as the first and as one without the cache; each input above has a test.

Quality: no second way to hash, name or write cache files; the command line opens the store and knows nothing else of it.

## Result

The built package (`dist/cli.js`), Node 24, 4 cores, 2026-12-27, main ef1956a9b, one first build and three later ones:

| Program | without cache | first build with it | later builds |
| --- | --- | --- | --- |
| Acorn 8.15 | 29.7 s | 32.4 s | 0.68 to 0.72 s |
| two small files | not measured | 7.4 s | 0.56 s |
| the same, `-O0`, which compiles the console library first | not measured | 29.4 s | 0.65 s |

`js2 --version` alone takes 0.45 s. All files written are equal. Acorn's build takes 2.3 MB on disk.

`issue-6794-cli` (a tolerated type error) and `issue-9188-function-store` (#9376) fail with one test each, on main too.

## Limits

- The question holds the absolute path of the entry, so another machine or checkout asks another question. Parts that can
  be shipped are the third kind, packages.
- A `wasm-opt` that loads its code from a shared library is told apart by the program file alone.
- Nothing removes old entries. The directory can be deleted at any time.
