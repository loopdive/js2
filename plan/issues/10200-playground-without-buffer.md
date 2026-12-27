---
id: 10200
title: "The playground loads again: no `Buffer` when the compiler's bundle starts"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: critical
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: website
goal: developer-experience
sprint: current
related: [10109, 10145]
---

# #10200 — The playground loads again

## Problem

Since the website deploy of 2026-12-27 17:27 UTC the playground is an empty page for every example:
`ReferenceError: Buffer is not defined`. `src/test262/same-bytes.ts` (#10145) reads `Buffer.compare` when it loads. The
website's bundle holds that file, by way of `test262-prepared-runtime.ts`, and a browser has no `Buffer`.

## Implementation Plan

- `same-bytes.ts` still keeps `Buffer.compare` from before any test runs, but only where there is a `Buffer`. Elsewhere
  it compares byte by byte.
- `tests/issue-10200-same-bytes-in-browser.test.ts` loads the file with and without `Buffer`.

## Result

The website built from this branch opens the playground in Chromium and runs `js/decorators.ts`.
