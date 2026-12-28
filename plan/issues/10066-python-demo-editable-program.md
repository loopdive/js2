---
id: 10066
title: "Website: the Python demo shows its program in the editor, runs it, and opens it in the playground"
status: done
completed: 2026-12-27
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: medium
horizon: s
feasibility: high
reasoning_effort: low
task_type: feature
area: website
goal: maintainability
---

## Problem

`/demos/python-import/` cut its code off at the bottom (420 pixels, then a
scrollbar), and a visitor could neither change it nor open it in the playground.
Asked for on 2026-12-27: Monaco for the code, and a link that opens the full
example. Builds on #10042, whose snippets have one file and no Python.

## Implementation Plan

- `website/playground/snippet.ts` is the component, for page scripts too:
  `new Snippet(root)` makes one program of all `<pre data-snippet="name.py">` in
  `root`, the first starts it. `snippets.ts` uses it for the marked blocks of a
  page.
- `program-link.ts` carries all files: `#file=main.ts&code=…&file=b.py&code=…`.
- Shared with the playground instead of copied: `compile-program.ts` (one script
  or several files) and `file-language.ts`, both out of `program.ts`.
- The page becomes a Vite entry in `website/demos/python-import/`, as
  `python-scene` is. Its builds stay in `website/public/`, its address stays.
- It shows the playground's example `python/readings`, which prints when run. So
  the section "Run it" with its input fields goes.
- `.panes pre` has no height limit on any demo page.

Acceptance: no code on the page is cut off; the edited files arrive in the
playground; one way to compile a program for snippets and playground.

## Result

Checked on the built site in Chromium, at 1280 pixels and as an iPhone 13: both
files are in the editor at full height, the program prints, an edited program
opens in the playground with both files, "Measure in this browser" still works.
The first run took 2.5 s.

Tests: `tests/issue-10042-website-snippets.test.ts` (links with several files),
`tests/issue-9877-python-playground.test.ts` (runs the example that the page
shows), `tests/issue-9518-python-import-page.test.ts` (the page's builds).
