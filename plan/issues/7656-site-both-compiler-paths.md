---
id: 7656
title: "The site shows the test262 numbers of both compiler paths side by side"
status: in-progress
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
  only set the comparison's `scope` / `strict` / `annex-b` attributes where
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
