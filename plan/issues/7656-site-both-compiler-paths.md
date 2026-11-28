---
id: 7656
title: "The site shows the test262 numbers of both compiler paths side by side"
status: done
completed: 2026-11-28
created: 2026-11-28
updated: 2026-11-28
assignee: ttraenkler/site-both-paths
priority: high
feasibility: medium
reasoning_effort: high
task_type: feature
area: website, test262
goal: ci-hardening
sprint: current
horizon: s
related: [7616, 7537, 7207]
---

# #7656 — both compiler paths on the site

## Problem

Since #7537 both conformance pages (`website/index.html`,
`website/public/benchmarks/report.html`) open on the IR view. The numbers of the
old path (legacy, direct AST→Wasm with the IR where it claims a function) are
only reachable with `?ir=0`, and the only on-page switch is a checkbox labelled
"IR". A visitor sees one path's numbers and nothing says a second measurement
exists.

Owner request (2026-11-28): the site shows not only the IR numbers but also
those of the old path.

## Implementation Plan

Website only. No compiler source, no workflow, no baseline file.

**One new module, `website/components/t262-path-comparison.js`** — the element
`<t262-path-comparison>` plus the pure functions it is built from. It is the
only place that knows how to turn one path's published files into "pass / total
for the scope in view" and into a provenance (commit + date):

- `t262LoadPath(ir, base)` — reads that path's report and edition buckets.
  A path whose file is missing, unmeasured or labelled with the other path
  resolves to "no measurement"; it never borrows the other path's file.
- `t262PathScopeSummary(pathData, { scope, strictOnly, excludeAnnexB })` —
  overall, overall + proposals, or a cumulative edition scope.
- the element draws one row per path from the same row function (label, pass /
  total, percentage, commit + date, a pass-rate bar) — one parameterised row,
  not a block per path.

**Reused, not copied**

- `t262-view-state.js`: `dataUrl` / `readData` / `fetchData` take the path as
  an optional last argument (default: the URL's). The comparison asks for each
  path explicitly through the same routing and the same `measuredIrData`
  check the IR view already uses.
- `t262-charts.js`: `T262_EDITION_SCOPE_RANK`, `t262IsEditionScope`,
  `t262NormalizeEditionLabel` for the cumulative edition order.
- The pages keep computing the selected path's detailed views as before; they
  only set the comparison's `scope` / `strict` / `without-annex-b` attributes where
  they already react to the edition slider and the filters.

**The switch** — the "IR" checkbox on both pages is removed. Each comparison
row carries a button ("Show details" / pressed for the selected path) that
calls the new `t262ViewState.selectIr(ir)`, which replaces `bindIrToggle`
(same behaviour: write the knob, load a fresh document). `?ir=0` and the
default keep their meaning.

**Trend** — `<t262-conformance-trend>` gets one more series: the other path's
standalone history, read through the same `fetchRuns` with the path passed
explicitly, drawn as a thin dashed line and named in the legend.

**Code-quality criterion** — no second copy of a per-path block in either
page; the two rows differ only by the `ir` flag passed to one row function;
the view-state functions gain a parameter instead of a sibling function.

**Tests** — values, not text pins: the default view lists both paths' numbers;
each number sits under its own label with its own commit and date; a missing
or mislabelled file of one path leaves the other row intact and reads "no
measurement" (never zero, never the other path's figure).

## Result

### What a visitor sees

On both pages, with no query flag, a block titled "test262 pass rate by
compiler path · <scope>" sits above the diagrams (landing page) and above the
report (report page). It has two rows, "IR path" and "Legacy path". Each row
shows the percentage, pass / total, a pass-rate bar, and "commit <sha> ·
<date>" of the run that measured it. A line below says the two paths are
measured by separate CI runs on the standalone target.

- The block follows the scope in view: the edition slider (cumulative edition
  scopes, "+ proposals"), the strict-mode filter, and on the report page the
  Annex B filter. The scope is named in the title.
- Each row ends in a button. The selected path's reads "Details shown below"
  (pressed); the other reads "Show details" and switches the diagrams,
  category table, error patterns and edition bars to that path. This replaces
  the "IR" checkbox.
- A path without a usable measurement reads "no measurement", has an empty
  bar and no commit, and its button is disabled. The other row is unaffected.
- The trend chart draws the other path's standalone history as a thin
  long-dashed line with its own legend entry ("Legacy path (its own runs)"
  under the IR view, "IR path (its own runs)" under the legacy view).
- On the report page the block is hidden under the retired JS-host lane
  (`?mode=host`), which neither path's comparison describes.

URLs are unchanged: the default is the IR view, `?ir=0` the legacy view; the
comparison is identical in both. When the IR status file says "unavailable"
the page still reloads as `?ir=0` (existing behaviour) and the IR row reads
"no measurement".

### How the two paths are kept apart

- `t262LoadPath(ir, base, fetchData)` (`t262-path-comparison.js`) reads each
  path only from its own files: the IR ones through `t262ViewState.fetchData(…,
  ir = true)`, i.e. the IR URL routing and the `measuredIrData` check; the
  legacy ones from the historical URLs. A legacy report labelled
  `compilerPath: "ir"` is dropped. IR edition buckets must name the same
  `baseline_sha` as the IR report; legacy buckets must be the bare array.
- `t262PathRows` takes each row's commit and date from that row's own report.
- `statusCounts` returns "absent" for a zero-total or stale summary, so a
  missing figure is never drawn as 0.

### Tests (`scripts/website-ir-view-state.test.mjs`, already run by `ci.yml`)

Eight new cases on values, with different figures per path so a swap is a
different number. Each was checked against a hand-made wrong twin of the module
(`.tmp/mutate.cjs`, eight mutations, all fail): rows swapped; label check
removed; zero instead of absent; run check removed; one commit for both rows;
edition sum not bounded; strict filter ignored.

Rendering was checked in Chromium against local fixture JSON (both views, both
pages, phone width, light and dark colour scheme, with and without an IR
measurement): the selected row's figure equals the donut's, no page error, no
horizontal overflow added.

### Review round (2026-11-28)

- **Regression fixed.** On `report.html?mode=host`, clicking "Standalone"
  rewrites the URL without a reload, and the trend's solid line switched to
  the IR history while the donut and the selected row stayed legacy. The trend
  and the comparison now use `t262ViewState.documentIr` — the path the
  document was loaded for — instead of re-reading the URL. Test: "keeps the
  trend on the path the document was loaded for across a lane switch".
- With `?ir=0` and no legacy standalone report the report page falls back to
  the host lane; the block now stays (legacy row "no measurement", IR row
  intact). It is hidden only when the host lane is chosen over a published
  standalone report. Not exercised in the browser, only read.
- The solid trend line's legend names the selected path ("Standalone pass rate
  · IR path"). The dashed other-path line starts at its first real run instead
  of ramping from zero at the project start.
- A strict edition figure is marked as an estimate where it is shown: "≈"
  before the percentage and the counts, and "estimate from commit …" as its
  source. `summary.estimated` carries it; a test pins which scopes set it.
- Removed guards that no test needed: the label check on edition buckets, the
  `t262IsEditionScope` filter (the rank lookup already skips unranked buckets)
  and the clamp on the strict share. `t262PathScopeSummary` is no longer
  exported. Eleven wrong twins now fail the test file (`.tmp/mutate.cjs`).
- Each row's button has an accessible name with its path ("IR path: show
  details").
- **Real file shapes, checked in the writers.** `test262-sharded.yml` (the
  step that fills `ir-measurement/`) writes `ir/test262-standalone-editions.json` as
  `{ ...run, editions }`, where `run` is the IR report's own metadata — so it
  carries `compilerPath: "ir"`, the report's `baseline_sha` and the measurement
  counts. `scripts/test262-ir-site-measurements.mjs` refuses to publish it
  unless `compilerPath === "ir"` and `baseline_sha` equals the report's, and
  `scripts/build-pages.js` copies it only if it passes `measuredIrData`. The
  loader's two conditions for IR buckets (the view-state measurement check,
  same `baseline_sha` as the report) therefore hold for every file the
  pipeline publishes. The legacy buckets are the bare array
  `scripts/generate-editions.ts` writes; the loader reads exactly that. The IR
  history index is `{ ...run, runs: [report metadata rows] }`, which the trend
  already reads through `summary.pass` / `summary.total`.

### Limits and follow-ups

- The legacy edition buckets file is a bare array with no commit of its own;
  an edition-scoped legacy figure carries the legacy report's commit and date
  (the two files are built together). The IR buckets are checked against
  their report.
- A strict edition scope is an estimate on both rows (the path's own strict
  share applied to the cumulative edition sum), the same estimate the landing
  page's donut draws. The landing page still has its own copy of the cumulative
  sum and strict scaling for the donut (`getStandaloneCumulativeEditionSummary`
  and `applySummaryRatios` in `website/index.html`), and both pages still have
  their own host-free rewrite. Folding those into `t262PathScopeSummary` is a
  separate cleanup: it changes the donut's degraded fallbacks and needs its own
  review. Not filed yet.
- The newer merge-queue figure for the current edition (#7616) is still shown
  only in the IR view's provenance line, not in the comparison row.
- Not verifiable offline: the deployed site and the real IR artifacts. The IR
  fixtures were derived from the legacy report.
- Open, not touched here: `scripts/test262-ir-site-measurements.mjs` still
  prints one `fatal: path … exists on disk` line per skipped pre-#7616 run and
  no summary.
- `tests/issue-4362-test262-paths-compact.test.ts` fails on main as well
  (5 of 5, same assertion with this change reverted); not caused here.
