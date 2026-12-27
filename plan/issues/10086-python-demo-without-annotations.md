---
id: 10086
title: "The Python demo page: no type annotations, shorter, measured in turns"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: feature
area: website
language_feature: python
goal: ir-full-coverage
depends_on: [10063, 10066, 10075]
---

# The Python demo without type annotations

`/demos/python-import/` says that js2 needs type annotations, which #10063 has changed, and its text is long.

## Implementation Plan

- The page and the playground show the same `readings.py`, now without annotations; `build.mts` reads that file, so the
  copy in `website/public/` goes. `scripts/python-import/annotated.py` is the version for Waspy, which needs them.
  A test compiles both and compares the bytes.
- The page says so at the top. The comparison of the ways to run Python comes first, then the builds of js2. The text is
  about half as long.
- `demo-figures.mts` measures the builds in turns, 15 times each: a machine that changes its speed used to favour a
  build.

Acceptance: the builds are those of #10075; no text on the page contradicts them; nothing is cut off at 1280 and 390
pixels.

## Result

Checked on the built site in Chromium at both widths: the program runs, "Measure in this browser" works, no code is cut
off. js2 and Waspy in one run of the script: 1.4 and 3.4 kB with gzip, first result after 1.03 and 1.11 ms, one round
8.14 and 10.7 µs. The start times are about level: another run had 1.10 and 1.09 ms. Regular Python takes 171 µs a
round; a run during a slow stretch of the machine gave 269, so that one is not on the page.

Tests: `tests/issue-10063-python-without-annotations.test.ts` compares the bytes of the annotated and the plain file,
`tests/issue-9518-python-import-page.test.ts` checks the page's builds.
