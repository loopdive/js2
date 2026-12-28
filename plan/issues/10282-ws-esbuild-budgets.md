---
id: 10282
title: "Use the bounded entry budget for ws and esbuild benchmark workers"
status: done
completed: 2026-12-28
sprint: current
created: 2026-12-28
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: testing
goal: npm-library-support
related: [10048, 10244, 10278]
---

## Reproduction

The [2026-12-28 refresh](https://github.com/loopdive/js2/actions/runs/52206608056)
on 54cb14dc recorded four compile-budget errors during Prepared code
generation. The 120 s limit stopped both performance drivers for each
package. The entry checks used a separate 900 s limit.

| Package | Artifact | Entry | Static child | Dynamic child |
| --- | --- | ---: | ---: | ---: |
| ws 8.23.4 | [fast-67](https://github.com/loopdive/js2/actions/runs/52206608056/artifacts/18020845688) | 237.902 s | 120.313 s | 120.299 s |
| esbuild 0.28.2 | [fast-58](https://github.com/loopdive/js2/actions/runs/52206608056/artifacts/18019943203) | 728.063 s | 120.128 s | 120.135 s |

## Implementation Plan

Use the existing largeGraphs policy in scripts/lib/npm-compat-limits.mjs
for these two packages. In tests/issue-10048-npm-compat-limits.test.ts
verify the shared entry limits and preserve the default budget controls.
Keep the workloads, inputs, checksum comparison and published evidence
unchanged. A fresh measurement is required for any compatibility verdict.

## Validation

The two new controls failed with the original 120 s limit. After the change
all 17 limit tests passed on Node 25.9.0. Comparing all 78 catalog rows with
ba8f8b59860ebc showed differences only for esbuild and ws. Three-way
merges of the two files with the budget and source-map branches produced
identical content in either order. The combined limits also preserved the
mime-db stack setting and the readable-stream, source-map and Zod budgets.
No package compilation was repeated.
