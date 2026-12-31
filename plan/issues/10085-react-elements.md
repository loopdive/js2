---
id: 10085
title: "Measure React element creation and cloning in a separate performance series"
status: done
completed: 2026-12-27
created: 2026-12-27
assignee: ttraenkler/codex
priority: high
reasoning_effort: high
feasibility: easy
task_type: performance
area: benchmarks
language_feature: modules
goal: performance
related: [8054, 9578]
---

# Measure React element creation and cloning in a separate performance series

The React performance driver only inspected the version export and counted
characters. The committed history on 8fb0c814cf94 contains 423 React
snapshots, including 289 per standalone lane. Grouping by package name alone
would connect unlike measurements.

## Implementation Plan

- In `tests/dogfood/npm-compat-perf-specs.mjs`, keep the public entry, existing
  input generators and numeric batch contract. Share one operation between
  Node and the generated React driver. Create an element, override a prop by
  cloning it, check identity, type, props and children, and consume the text.
- Give this operation its own stable workload identifier. Forward it from
  `scripts/generate-npm-compat-report.mjs` on success and failure through
  `packagePerfRecord`, `npmPerfRows` and `npmPerfHistoryPoint` in
  `scripts/lib/npm-compat-perf.mjs`. In `website/components/npm-compat-chart.js`,
  select historical points for the current workload. Leave untagged packages
  and all previous measurements intact.
- In `tests/issue-10085-react-elements.test.ts`, exercise the published API,
  both generated drivers, the partial-report merge and chart selection. Check
  differing inputs, missing or broken exports, failed and stale measurements,
  and continued display of untagged histories.
- Verify both standalone lanes with the regular report generator. Require
  matching checksums and verified optimization. Run focused tests and check
  formatting. Keep diagnostic results out of the committed artifacts.

## Verification

Node 25.9.0 ran both official React 19.2.6 performance lanes on the working
tree based on 8fb0c814cf94. Each used a fresh process with
`--max-old-space-size=1280 --stack-size=4000 --import tsx` and
`scripts/generate-npm-compat-report.mjs --only react --no-write --perf-only`,
selecting one lane per run, a 900000 ms budget, a partial output file and an
inspection binary. Both artifacts verified at O4 with the standard omission
of Flatten. Both validated and instantiated with zero imports.

| Lane              | Wasm bytes | Checksum | Operations per batch | Wasm µs | Node µs | Paired speed |
| ----------------- | ---------: | -------: | -------------------: | ------: | ------: | -----------: |
| standalone-static |    969,633 |      111 |               26,888 |   3.346 |   1.008 |       0.301× |
| standalone-dynamic |   969,884 |       54 |               26,262 |   3.331 |   1.013 |       0.304× |

The times are warm medians over nine alternating pairs after two warmup
pairs. The speed is the median of paired Node/Wasm ratios. This is a local
measurement of React element manipulation and validation in the development
build. It does not measure rendering. The old import probe is incomparable.

Reloading the inspected modules matched all 55 additional batch checks for
0, 1, 3, 11 and 101 iterations, including ten dynamic seeds. Merging each
real partial in memory with the 1,245-run history kept all 423 prior React
snapshots and added one. The chart showed only the new operation. The
committed reports were left intact. The focused Vitest run passed 56 tests
across eight files. Prettier checked the six changed files.
