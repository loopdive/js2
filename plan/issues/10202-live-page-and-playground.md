---
id: 10202
title: "The playground and the operating system page work on the live website again"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: critical
horizon: s
feasibility: easy
task_type: bug
area: website
goal: ir-full-coverage
sprint: current
related: [10099, 10145, 10066, 10108]
---

# The playground and the operating system page work on the live website again

Measured on https://js2.loopdive.com at 2026-12-27 17:56 UTC, after the deploys of 17:27 and 17:43:

1. Every page that compiles stops with `ReferenceError: Buffer is not defined`, the playground included.
   `src/test262/same-bytes.ts` (#10145) reads `Buffer.compare` while it loads, and the compiler's entry for the
   website reaches that file.
2. `/demos/operating-system/` stops with `Cannot read properties of undefined (reading 'endsWith')`. #10066 gave
   `createSnippetEditor` the name of the file instead of its language; the page (#10099) landed beside it and passed
   the language. Nothing checks the types of the website, so neither pull request nor the build noticed.

## Implementation Plan

- `same-bytes.ts` compares in a loop where there is no `Buffer`. With Node nothing changes.
- `files-view.ts` passes the file name. Its own table from file names to languages goes: the editor has one.
- `issue-10108-browser-bundle.test.ts` already bundles the compiler as the website does. It now also runs the bundle in
  a context that has only a browser's globals.
- A new test checks the types of `website/demos/*/*.ts` against the modules that they share.

Correct: both pages work in Chromium on a build of the website, and each test fails without its fix.
Quality: no second table of languages, no new module in `src/`.

## Result

- Chromium on a local build: the playground compiles and shows its calendar; the operating system page runs its
  commands, pipes, edits while running, refusals, shipped pages and the kept build.
- Each of the two tests fails on the code before and passes now. They take 3 and 6 seconds.
- Left out: `website/playground/*.ts` has about 15 type errors of its own, so the new test covers the demos only.
