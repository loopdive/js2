---
id: 10223
title: "The website builds again: one worker after the other, and no imports of deleted files"
status: done
completed: 2026-12-27
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: website
goal: maintainability
related: [10159, 10033, 10117]
---

## Problem

No website deployment has succeeded since 2026-12-27 21:10 UTC, for two reasons:

- The notebook, the package sandbox and the playground's optimized build import
  `lib-loader.js` or `ts-lib-files.js`, which #10033 deleted: js2 brings the
  declarations itself now. The notebook also imports `embedderHostImport`,
  which #10117 replaced by `hostService`.
- `vite build` runs out of memory at 8 GB, also with the imports repaired. Vite
  bundles all workers at the same time, and six of them hold a compiler of
  their own.

## Implementation Plan

- Remove the imports; the notebook's `program-host.ts` uses `hostService`.
- `website/playground/vite-plugin-one-worker-at-a-time.ts`, a plugin of Vite's
  worker builds: `buildStart` waits for the worker before it, `closeBundle`
  lets the next one start. The limit stays at 8 GB.
- `tests/issue-10223-website-imports.test.ts` bundles the site's scripts with
  esbuild in 4 seconds, which finds a missing file or a missing export.

## Acceptance criteria

- `pnpm run build:playground` ends within 8 GB.
- `tests/issue-10223-website-imports.test.ts` passes, and fails with the old
  imports.

## Result

Node 25.9, 4 cores, 16 GB, main at c12352345 with the imports repaired:

| `vite build`           | peak memory | result        |
| ---------------------- | ----------- | ------------- |
| all workers together   | 9.1 GB      | out of memory |
| one after the other    | 6.4 GB      | done in 254 s |

The steps after it, up to `scripts/build-pages.js`, end without an error. In
Chromium on that site the notebook trains its model, the operating system lists
its files, and the snippets and the playground compile and run.
