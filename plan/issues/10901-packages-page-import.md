---
id: 10901
title: The packages page does not load because a script imports a moved file
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
assignee: ttraenkler/bench-speed
priority: high
horizon: s
feasibility: easy
task_type: bug
area: website
goal: npm-library-support
related: [10223]
---

## Problem

`website/public/packages/type-shares.js` imports `./element.js`, which moved to
`website/public/shared/element.js`. The page's script fails to load, so
`/packages/` stays at "Loading the packages …" for every package. Vite copies
`website/public` unread, so neither the build nor the test of #10223 noticed.

## Implementation Plan

- Import `../shared/element.js`.
- `tests/issue-10223-website-imports.test.ts` also bundles the scripts of the pages
  and workers under `website/public/packages` and `website/public/demos`, found by
  pattern, so a new page is covered without an entry.

## Result

The test fails on the old import ("Could not resolve ./element.js") and passes
now. In Chromium the page lists the packages and runs Acorn.
