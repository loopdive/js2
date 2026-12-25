---
id: 9559
title: "The package does not build: the test262 worker contains a compiler source file"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: release
goal: standalone-mode
---

# #9559 — The package does not build: the test262 worker contains a compiler source file

## Problem

`pnpm run build` on main 552b9ba5a3 (2026-12-25) ends with `dist/test262-worker.js bundles 1 compiler source module(s)
(e.g. src/shared/contracts/native-output.ts)`. `prepublishOnly` runs that build, so nothing could be published. Since
#9316 `scripts/test262-native-drain.mjs` reads the printed text through that file. No check of the merge queue builds
the package.

## Implementation Plan

- The rule protects the package from a second copy of the compiler (20 MB, #6794). `src/shared/contracts/` holds small
  files that import nothing from the compiler, so the rule lets them in. Every other file of `src/` still stops the
  build, also one that such a file would import.
- The worker's bundle moves from `scripts/build-test262-cli.mjs` to `scripts/lib/test262-worker-bundle.mjs`, so that a
  test can make it. The options that both scripts of the package share are written once.
- `tests/issue-9559-test262-worker-bundle.test.ts` makes the bundle and joins the guard suite, which the merge queue runs.

## Result

`node scripts/build-test262-cli.mjs` writes both files (worker 280 KB). The test takes under a second.
