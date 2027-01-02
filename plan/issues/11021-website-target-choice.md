---
id: 11021
title: "Website: every page shows all compile targets, or the one chosen in the menu"
status: done
sprint: current
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: feature
area: website
goal: npm-library-support
related: [11020, 10056, 10425, 9212, 9904]
---

# #11021: one choice of the compile target for the whole website

## Problem

The project lead on 2027-01-01:

- "The page should not be limited to one target" (the npm page).
- "A user should be able to select for the whole website with all pages whether to see all targets (default) or select one."
- "For wasm runtimes show both by default but allow to pick one."

Before, the conformance pages had `?backend=` (WasmGC unless chosen), the benchmark pages `?target=` (linear memory unless
chosen, native always beside it), each with its own buttons, and no page remembered what another one had.

## Implementation Plan

One state, in `t262-view-state.js`: the target is `all` or one of WasmGC, linear memory and native. Every page reads it, and
the menu (`site-nav.js`) is its only control. It is remembered (`localStorage`), and the address names it, so a link shows the
same. An opened link decides; after a step back what the visitor chose since does.

- Benchmarks, the Python page and the npm page filter their lanes with the one rule in `benchmark-speed-data.js`
  (`lanesFor`, `missingFrom`). `<benchmark-engine>` keeps the choice of V8 or Wasmtime, both by default.
- `t262-target-donuts.js` draws one donut per shown target. It replaces three copies of that code: on the homepage, the
  conformance report and the blog.
- Homepage: feature rows and editions have one count where the targets agree. Where they differ, every target is named and the
  badge follows the lowest.
- Conformance report: with all targets, the edition cards, causes and categories are those of one target. `?backend=` chooses
  it below the overview.
- The trend graph draws the shown targets and the two older lanes.
- The playground compiles for exactly one target. It opens with the chosen one where a page can run it.

Acceptance criteria:

- [x] All targets by default on every page that has figures of several; one choice filters all of them and survives the change
      of the page.
- [x] A target without a measurement says so, and no other figure stands in for it.
- [x] Quality: one rule for the lanes and one component for the donuts; the two older switches are gone.

## Verification

- `scripts/website-ir-view-state.test.mjs`: default, memory, links, the way back.
- `tests/issue-11021-site-target.test.ts`: the menu. `tests/issue-9212.test.ts`, `issue-9303`, `issue-9154`,
  `issue-10056-benchmark-engine` and `issue-11020-npm-page-order`: what the pages show for all targets and for one.
- In Chromium with the published results: every page for all targets and for one, at 1300 and 390 px.
