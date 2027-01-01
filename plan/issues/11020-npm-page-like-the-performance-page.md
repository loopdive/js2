---
id: 11020
title: "Website: the npm page looks like the performance page, sorts packages, and has a summary on the homepage"
status: done
sprint: current
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: website
goal: npm-library-support
related: [3757, 8911, 10067, 10678, 8054]
---

# #11020: the npm page like the performance page

## Problem

The project lead on 2027-01-01:

- The npm compatibility page should be designed like the performance page.
- Packages that are parts of other packages sort behind the top-level ones, so that packages such as React move up.
- The order can be changed, also by speed.
- The main page has a summary of npm compatibility with a few popular packages.

## Implementation Plan

- The table of `<benchmark-table>` (speeds, trend, details that open) moves to `website/components/benchmark-rows.js`, and
  `<npm-compat-chart>` draws its packages with it. Both pages load the same `benchmark-page.css`. The choice of a target and
  the choice of an order are the same buttons, `choice-buttons.js`.
- `npm-compat-chart.js` splits by concern: `npm-compat-data.js` reads the report and orders the packages,
  `npm-compat-details.js` says what an open package shows, and the element itself has only the controls.
- A package is part of others when another package of the lists, or one of a few well-known ones, has it among its regular
  dependencies. `pnpm run refresh:npm-parents` finds that out with npm's own resolver and writes
  `website/public/npm-package-parents.json`. Within a group the weekly downloads decide.
- The homepage shows the same element with `view="summary"`.

Acceptance criteria:

- [x] React and ReactDOM are among the first packages; packages such as `semver` and `ansi-styles` are in a group of their own.
- [x] Orders: popularity, warm speed, cold speed. The choice stays in the address (`?sort=warm`).
- [x] The page still explains missing, failed, partial and older results, without raw diagnostics.
- [x] Quality: one table renderer, one page style and one kind of choice button for both pages.

## Verification

The performance page is identical to the pixel before and after the move, at 1400 and at 390 pixels width. The npm page has no
horizontal overflow at either width.

Tests: `tests/issue-11020-npm-page-order.test.ts` for the order and the summary; the earlier tests of the page now read what it
shows, through `tests/helpers/npm-page.ts`.

The page follows the same choice of WebAssembly and engine as the other pages and says when a choice has no figures; links to
it keep the choice. The homepage loads the report only when the section comes near.

What changed in the figures: "pass all of their own tests that we run" leaves out tests that fail in Node too. Before, one such
test kept a package from counting.
