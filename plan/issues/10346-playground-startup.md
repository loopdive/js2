---
id: 10346
title: "Measure and reduce the JavaScript needed to start the playground"
status: in-review
sprint: current
created: 2026-12-28
updated: 2026-12-28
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

## What the editor needs

The static import chain from `website/playground/program.ts` to `compile-program.ts` brought in the compiler and its built-in Intl data. The editor can take a snapshot of its files before requesting the compiler. Keep the helper for Python's extra declarations with the compiler so the development bundle still discovers its named import. Use the existing syntax parser for symbol navigation and load the TypeScript emitter only for a benchmark or the AST panel.

The original AST example test also failed on `examples/js/decorators.ts` with the package parser. Erasure correctly refused the decorators, then the panel's ESNext fallback retained `@`, which Acorn rejected at line 50. Lower to ES2022 on the fallback path in `website/playground/ts-erase-types.ts` and check the same panel code for every example. Require original offsets for all other examples and disable position mapping for generated decorator code.

## Result

The editor snapshots the inputs before loading `compile-program.ts`. Automatic compilation still runs on page load. Symbol lookup uses the compiler's existing syntax parser. Opening the AST tab or a benchmark loads the TypeScript package used for emission.

Two full production builds on Node 25.9.0, measured at `dist/playground/playground/index.html`, gave the following results for the loading change. Each gzip size is the sum of individually compressed files. The first row includes just the HTML's module script and module preloads. The second row includes the automatic compiler request and its dependencies. The final row measures all distinct JavaScript paths the local server served by three seconds after preview, including workers.

| JavaScript, bytes gzip | Before | After |
| --- | ---: | ---: |
| Static entry and preloads | 6,113,979 | 1,219,775 |
| Main thread through first compile | 6,113,979 | 5,083,628 |
| Including background work, median | 14,736,759 | 13,706,412 |

In three fresh Chrome 159 contexts per build over loopback, the first visible editable line moved from 2,595 to 359 ms at the median. The median first compile completion changed from 2,537 to 2,814 ms, the preview from 2,595 to 2,887 ms. The machine was busy, and these small samples do not establish a speedup for first compilation. The compiler chunk still costs 3.86 MB gzip. The split removes the standalone TypeScript emitter from the default page and lets the editor appear earlier.

The static graph test failed on the original `src/index.ts` import and now passes. All 24 browser bundle and type erasure tests passed, including the final decorator fallback. The mixed Python example produced `readings.py.ts` with both expected functions. TypeScript-only and Python-only inputs required no extra declarations.
