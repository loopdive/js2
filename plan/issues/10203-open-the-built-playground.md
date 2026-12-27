---
id: 10203
title: "Open the built playground in Chrome before the website is published"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: high
sprint: current
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: tooling
goal: developer-experience
related: [10159]
---

## Problem

On 2026-12-27 the website was published with a playground that stayed empty:
`src/test262/same-bytes.ts` read `Buffer`, which browsers lack, when it was
loaded. Vitest runs the same modules in Node, so every test passed, and the
deploy looks only at whether the build ends.

## Implementation Plan

`scripts/check-built-playground.mjs` serves the finished site, opens
`/playground/` in the Chrome of the runner and reads the page: the first example
has to have drawn into the preview. `deploy-pages.yml` runs it between the build
and the upload, so an empty playground is not published and the site stays as it
is. It needs no new package.

Not part of this issue: the repair of `same-bytes.ts`, which has its own pull
request, and a check in the merge queue, where the build alone takes four
minutes.

## Acceptance criteria

- The check fails on the build of main a80bc4346 and names the error.
- It passes on a build whose playground works.

## Result

Builds of main a80bc4346, checked with Chromium on 4 cores:

- As it is: the check ends after 3 s with exit code 1 and prints "Uncaught
  ReferenceError: Buffer is not defined".
- With `globalThis.Buffer?.compare` in `same-bytes.ts`: it passes after 11 s.
