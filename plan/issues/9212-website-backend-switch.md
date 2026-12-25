---
id: 9212
title: "The website offers WasmGC or linear memory instead of compiler paths"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: medium
task_type: feature
area: website
goal: developer-experience
---

# #9212 — a WasmGC / linear memory switch on the conformance pages

## Problem

A visitor could open the older direct codegen (`?ir=0`, the link in the trend graph's legend) and the retired JS host
(the switch on the report page) in full detail. Both are history. The choice that matters to someone who compiles a
program is the memory model: WasmGC or linear memory.

Decision by the project lead, 2026-12-25: a switch between the two on the website; the older compiler path can no
longer be selected. Direct codegen and the JS host stay as background lines of the trend graph (#9154).

## Implementation Plan

- `website/components/t262-view-state.js`: one knob, `?backend=wasmgc|linear`, replaces `?mode=` and `?ir=`; old
  links open the default view. It owns the names, the URLs of each backend's artifacts (#9211) and the switch.
- `website/index.html`, `website/public/benchmarks/report.html`: show the selected backend only; delete the views and
  fallbacks of the older lanes. A missing measurement says "not measured yet", never zero.
- `website/components/t262-conformance-trend.js`: the selected backend is the main line; the other backend, direct
  codegen and the JS host are background lines without a link.
- The IR measurement also counts the feature rows (`generate-editions.ts --feature-examples-out`), which only the
  older lane had.

Acceptance: the WasmGC figures are those shown before; linear memory shows its own figures or "not measured yet"; no
link or parameter opens an older lane; the pages lose more code than they gain.

## Result

`website/index.html` lost about 1,000 lines, `report.html` about 1,050. Checked in Chromium with the published data of
2026-12-25: WasmGC, linear memory without a measurement, and linear memory with a simulated one.

Tests: `tests/issue-9212.test.ts`, `scripts/website-ir-view-state.test.mjs`,
`scripts/test262-ir-pages-artifacts.test.mjs`.
