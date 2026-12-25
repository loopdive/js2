---
id: 9175
title: "The website shows Acorn on linear memory beside WasmGC"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: infrastructure
area: ci
goal: performance
related: [3780, 8054, 9171]
---

# #9175: the website shows Acorn on linear memory beside WasmGC

## Problem

The npm page shows Acorn's speed on WasmGC only. The linear-memory backend parses the same bundle at about the same
speed, and nobody can see it.

Measured with the changed generator (Node 25.7.0, x64 cloud box, 2026-12-25, main `3c14229844`, wasm-opt -O4,
Acorn parses its own bundle, checksum equal to Node's):

| Backend | Wasm | Node, same rounds | Share of Node's speed |
|---|---|---|---|
| WasmGC | 29.3 ms | 12.3 ms | 40 % |
| Linear memory | 33.7 ms | 14.7 ms | 42 % |

## Implementation Plan

- `generate-npm-compat-report.mjs`: `measurePreparedLane` takes the compile target; Acorn measures one more lane,
  `linearDynamic`. The other packages are unchanged. The lane adds about 2.5 minutes to Acorn's job.
- `npm-compat-perf.mjs`: a table says where the history keeps each lane, in place of one branch per lane.
- `npm-compat-chart.js`: a package with that lane gets a second line, and the legend names "WasmGC" and "Linear memory".

## Acceptance criteria

- [x] The Acorn run records both backends with the right checksum.
- [x] Chart, perf rows and history keep them apart; packages without the lane look as before
      (`tests/issue-3781-npm-perf-lanes.test.ts`, `tests/issue-8054-npm-compat-chart-path-switch.test.ts`).
