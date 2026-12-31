---
id: 10648
title: "Show the official Node.js test sample and its history on the website"
status: done
assignee: ttraenkler/codex
created: 2026-12-30
updated: 2026-12-30
completed: 2026-12-30
priority: medium
horizon: s
feasibility: high
task_type: feature
area: website
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10302, 10333]
---

# Official Node.js test results

## Implementation Plan

Use one component on both pages with the existing conformance gauge and
trend chart. Keep port tests, the path suite and HTTP performance separate.
Use the JS² WasmGC entry of [the published results](https://runtimes.js.org/view/node.json).
Count tests across areas and plot only comparable runs. The denominator
includes skips. The sample takes every fifth eligible bundled test file.

## Verification

The initial series comes from the Node test artifacts of
[28 December](https://github.com/js-runtimes/js-runtimes.github.io/actions/runs/52296225945),
[29 December](https://github.com/js-runtimes/js-runtimes.github.io/actions/runs/52513892167)
and [30 December](https://github.com/js-runtimes/js-runtimes.github.io/actions/runs/52605344776).
Pages merges the saved series with the previously published history and the
latest measurement. The JS² run ID identifies a point across republications.

See `tests/issue-10648-node-compat-history.test.ts` for the data and rendering
checks. Chromium rendered both pages at desktop width and the report at 375px.
