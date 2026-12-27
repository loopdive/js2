---
id: 10029
title: "Keep installed package boundaries in benchmark module keys"
status: done
completed: 2026-12-27
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: benchmarks
language_feature: dynamic-import
goal: npm-library-support
related: [8054, 9089, 9612]
---

## Problem

The two ESLint performance drivers report that `import(fileURL.href)`
reads an export with no Prepared home. The driver lives inside the
installed package. Keying the graph relative to its directory strips
`node_modules/<package>` from the configuration loader. Its computed
import can then name every application module, including the synthetic
typed entry. A small CommonJS reproduction identified the missing binding
as the host wrapper `host$0` in `entry.ts`.

A nested install also needs the outer package boundary. Starting at the
nearest `node_modules` leaves a hoisted dependency under `../dep`, so
its own computed import can still name the synthetic entry.

## Implementation Plan

- In `scripts/lib/resolved-program.mjs`, choose the graph root from the
  canonical driver path. Keep the outermost `node_modules` component in
  installed package keys. This lets #9089 identify the innermost package
  of each file, including hoisted dependencies. Retain the driver directory
  for applications. Reuse `resolveCjsLoaderGraph` to key files and import
  edges together.
- In `tests/issue-10029-installed-driver-keys.test.ts`, exercise the real
  benchmark driver at both arities with a small installed CommonJS package.
  Check the failure before the fix, then validate, instantiate and check
  the results. Include a symlink to a nested scoped package and a
  hoisted dependency. Check the canonical keys and both the relative and
  bare import edges. Verify application code still refuses.
- Quality requires one root decision per graph. Reuse the package rule
  from #9089 through the existing file keys. Remove the redundant spread
  of the typed entry's files when returning the joined program. Preserve
  benchmark inputs, budgets and compiler checks.

## Result

Both installed cases reproduced the missing export on `cbabf79eb979`.
Keeping only the nearest installation fixed the direct case. Adding a
hoisted dependency with its own computed import reproduced the refusal
for the nested scoped package.

With the outermost boundary, the symlink resolved to the physical
`./node_modules/outer/node_modules/@scope/counter/api.js` and its bare
`dep` import to `./node_modules/dep/index.js`. The two Wasm exports
instantiated with arities one and two and returned 9 and 18 for three
calls to the test package. The application still refused the computed
import. All 10 selected tests passed on Node 25.9.0, including the five
#9089 cases and two #8054 graph checks.

Graph construction chooses the root once per benchmark. The full ESLint
performance runs and separate API workload remain untested here.
