---
id: 10219
title: "Website: an opened feature row on the homepage fits a phone's screen"
status: done
completed: 2026-12-27
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: website
goal: maintainability
related: [10042]
---

## Problem

On a phone, 39 of the homepage's 87 feature rows with an example make the page
wider than the screen when they are opened, so it scrolls sideways. Measured on
the live site on 2026-12-27 in Chromium as an iPhone 13 (390 pixels): up to 461
pixels, and 476 with the row's code in the editor (#10042).

## Implementation Plan

Two rules in `website/index.html`:

- `.feat-row`: the middle column is `minmax(0, 1fr)`. With `1fr` it never gets
  narrower than its longest unbreakable word.
- The code's limit of 40 characters on small screens replaced the general
  `max-width: 100%`. It is `min(40ch, 100%)` now.

## Acceptance criteria

- No opened row is wider than the screen, with and without the editor.
- `tests/issue-10219-website-feature-rows-phone.test.ts` passes.

## Result

The live page with the two rules changed: 390 pixels for all 87 rows, and with
one row's editor open and its program run.
