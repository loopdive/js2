---
id: 9596
title: "The npm suites get time, timers and Node's web API, and the page compiles on the default path"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: testing
goal: npm-library-support
related: [7013, 9578]
---

# #9596: the npm suites get time, timers and Node's web API, and the page compiles on the default path

## Problem

Since 2026-12-25 21:50 UTC the npm page shows 0 passing tests for most packages, and 12 of 24 packages as not compiling
(`benchmarks/results/npm-compat.json` on main, measured 20:02 to 21:43 UTC).

1. **0 tests.** Since PR 9234 the suites compile on the IR path. A program with timers imports `env.__monotonic_now` and
   `env.__wake_after`, one that names `Response` or `AbortController` also `env.__page_exchange`. The suite's embedder
   knew none of them and refused the program: "standalone binary retained 2 host import(s)".
2. **uuid.** The isolated worker gave the program no imports at all.
3. **clsx.** The generated file has type annotations and was named `.mjs`.
4. **"Does not compile".** The row for the published entry still used the old compiler with 2 GB of memory and 120 to
   600 seconds, not the compiler of the suite in the same card.

## Implementation Plan

- `tests/dogfood/upstream-embedder.mjs`: one class that provides the imports a program declares. The clock is the
  program's own: it jumps to the next timer when nothing else is left to run. The page side is the existing `PageHost`
  over Node's globals. The three callers in the lane (whole run, isolated worker, compile worker) use it. Any other
  import still refuses the program.
- `tests/dogfood/package-entry-harness.mjs`: the options of the suites, 12 GB of memory, one limit of 900 seconds
  (TypeScript: 2,700). The options per package go away: `allowFs` is an error since #8110.
- `tests/dogfood/eslint-harness.mjs`: a copy of the package-entry harness; becomes a call of it.
- Acceptance: `tests/dogfood/upstream-standalone-lane.test.ts` covers a timer and an interval; the suites below report their tests.

## Result

Measured on 2026-12-25 on this branch (main 52fd9a9e85), 4 cores, `pnpm run dogfood:<package>-upstream-suite`:

| Package | On the page (IR path, zeros) | On the page before (old path) | This branch |
| --- | --- | --- | --- |
| lodash | 0 of 62 | 59 of 62 | 62 of 62 |
| redux | 0 | 16 of 82 | 79 of 82 |
| marked | 0 | 17 of 30 | 30 of 30 |
| clsx | 0 | 32 of 32 | 32 of 32 |
| moment | 0 | 4 of 10 | 10 of 10 |
| cookie | 0 of 63,740 | 63,735 | 63,734 |
| uuid | 39 of 75 | 50 of 75 | 51 of 75 |
| prettier | 0 of 151 | 52 of 151 | 57 of 151 |

The other 94 tests of prettier need `node:assert` (PR 9316), the rest of uuid mostly secure random numbers (PR 9397).

Published entries that did not compile on the page and compile to a valid module now: react-dom (114 s), webpack
(113 s), lit (47 s), styled-components (145 s), tailwindcss (238 s), three (346 s). Webpack reports `require` calls in
getters without a module, so it compiles but would not run completely. Still open: axios (`node:events`, PR 9316),
eslint (`import()` of a computed name), stylelint (`import.meta.url`), jsdom (a JSON file's diagnostics), jest (over
560 s), typescript (about 20 minutes).

The merge queue's check that compiled packages validate (`scripts/check-dogfood-validation.mjs`) uses the same harness.
jest leaves its list: it never compiled there on main, and now runs into the limit of 15 minutes. lit joins it, and the
list of packages known to be invalid, which held only lit, is gone.
