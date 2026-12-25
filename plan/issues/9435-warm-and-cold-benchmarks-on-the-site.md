---
id: 9435
title: "The homepage sums up the benchmarks, the benchmark page shows all of them, both warm and cold"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: website
goal: performance
related: [874, 1764, 9171, 9175, 9322]
---

# #9435: benchmark summary on the homepage, all results on the benchmark page

## Problem

The homepage shows every micro-benchmark and nothing about real programs. Octane is not published at all, and the npm
packages (Acorn, uuid) are only on the benchmark page. Most series have a warm time and no cold one.

## Implementation Plan

- **One cold measurement for all series**, `benchmarks/cold/`: a fresh process holds the program in memory, then the
  clock runs from loading it to its first result. Wasm and JavaScript take turns, the median of 9 processes counts, and
  both must return the same result. `cold-times.ts` (Octane, micro-benchmarks) and `npm-compat-cold.mjs` (npm packages)
  only build the two programs.
- **Octane is published** by `benchmark-refresh.yml` from main: `benchmarks/octane/publish.mjs` writes
  `benchmarks/results/octane.json`, `benchmark-lifecycle.mjs` checks and packages it like the other files.
- **One reader for all series**, `website/components/benchmark-speed-data.js`, and one element, `<benchmark-speeds>`,
  for the homepage summary and for the full tables. It replaces the chart code inside `index.html`.
- The homepage names a program of Octane or npm when its warm speed is at least a third of V8's. The rule is applied to
  the published figures, so no program is picked by hand. The ratio is always printed.
- Quality criterion: no series has its own cold measurement or its own table code.

## Result

Local run on 2026-12-25 on e2e8a41cca, speed relative to V8 (1 = equal), warm / cold:

| Program | warm | cold |
| --- | --- | --- |
| uuid | 1.09 | 0.17 |
| Acorn, WasmGC | 0.39 | 0.27 |
| Acorn, linear memory | 0.40 | 0.47 |
| cookie | 0.19 | 0.10 |
| Octane richards | 0.07 | 0.20 |
| Octane navier-stokes | 0.09 | 0.12 |
| 24 micro-benchmarks, median, WasmGC | 0.98 | 1.09 |
| 24 micro-benchmarks, median, linear memory | 0.83 | 1.05 |

- No Octane program reaches a third of V8's speed on main today, so the homepage leaves the group out until one does and links
  to all Octane and npm results. zlib, code-load, typescript
  and mandreel do not run yet and are listed with their reason.
- Two cold figures are measured differently, and the page explains them: Wasmtime starts an instance of a module that is
  already compiled, and the "Four programs" chart runs with the optimizing compilers off.
- `octane.json` is not committed here. Until the first refresh on main the page says "Not measured yet."
