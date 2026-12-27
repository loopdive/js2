---
id: 10201
title: "The compiler loads in a browser again: no Buffer at module level"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: website
goal: maintainability
---

# The compiler loads in a browser again

Since #10145, the playground and each program that a page of the website runs fail with `Buffer is not defined`.
`src/test262/same-bytes.ts` reads `Buffer.compare` while it loads, and the compiler's entry imports it.

## Implementation Plan

- `same-bytes.ts` takes `Buffer.compare` where there is a `Buffer`. Its callers compare compiled test262 programs, which
  no browser runs.
- `tests/issue-10108-browser-bundle.test.ts` also loads the bundle, in a context without Node's names.

Acceptance: the test fails before the repair and passes after it; a program runs on the built site.

## Result

The test failed with the same message as the live site and passes now. On the site built from main with the repair, the
program of `/demos/python-import/` runs in Chromium.
