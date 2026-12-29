---
id: 10346
title: "Measure and reduce the JavaScript needed to start the playground"
status: in-review
sprint: current
created: 2026-12-28
updated: 2026-12-29
priority: medium
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: performance
area: website
goal: performance
parent: 10339
related: [10108, 10309, 10109]
assignee: "ttraenkler/codex"
---

# Measure and reduce the JavaScript needed to start the playground

## Problem

The earlier `node:fs/promises` resolution failure was fixed on main. The [d06378f37a Pages job](https://github.com/loopdive/js2/actions/runs/52258426493/job/161606094746) built and opened the playground successfully and both browser regression tests passed locally. The local minified playground chunk was 12,190.15 kB, 4,105.28 kB gzip. Five compiler workers also exceeded 12 MB each across different entry points. Adding those files together does not describe any one visit.

## Implementation Plan

- Inspect the production dependency graph from `website/playground/main.ts` and `website/playground/vite.config.ts`. Measure the actual initial module graph separately from on-demand workers and other demos. Keep the existing browser filesystem stub regression.
- Check which functionality can wait for interaction. Prefer lazy loading an unnecessary dependency to changing cache keys or thresholds. Compare the same production entry and verify default editor and compile behavior.
- Record compressed bytes and, when a real browser is available, cold time to editable input and first compilation separately. Do not infer elapsed time from a size measurement.

## Result on the worker-based playground

Main now compiles in a worker. Keep the current worker, incremental updates, and
mixed-language declarations intact. Use the existing frontend parser for navigation.
Load the full TypeScript package for the AST tab or a benchmark. The AST tab waits
for both parsers before rendering the current model, including edits during loading.
The eraser now owns the fallback to ES2022, which handles the decorator example
and disables hover mapping when source offsets change.

Built the same playground input twice with the production Vite configuration on
Node 25.9.0. Compared main at `384236be1552` with this change in three alternating
cold Chrome 159 sessions per build over loopback. Each size sums individually
gzipped scripts, counting each requested path once.

| Scope | Main | This change |
| --- | ---: | ---: |
| Entry and module preloads, bytes | 2,261,557 | 1,232,477 |
| Main thread through preview, bytes | 4,130,847 | 3,102,506 |
| All JS including workers three seconds after preview, bytes | 10,909,451 | 9,880,371 |
| Editable line, median ms | 242 | 206 |
| Automatic compile complete, median ms | 2,881 | 2,782 |
| Preview, median ms | 2,919 | 2,818 |

The initial download shrank by 1,029,080 bytes (45.5%). Three local runs cannot
establish a latency improvement. A separate browser session rendered the default
and decorator ASTs without a script error. The browser bundle and erasure suites
passed all 24 cases. The playground import check also passed. The unrelated
indirect-call fixture failed identically on main and is tracked in
[the LiveCode issue](https://js2wasm.loopdive.com/dashboard/issue.html?slug=10430-livecode-observers).
