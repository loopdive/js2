---
id: 9633
title: "The packages on the website are loaded in a way that keeps the browser from storing their machine code"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: medium
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: performance
area: website
goal: performance
related: [9462, 9564, 9565]
assignee: "ttraenkler/cold-start"
---

# #9633 — The machine code that a browser keeps

## Problem

Chrome stores the optimized machine code of a Wasm file of 128 kB or more and uses it from the second visit on, but only
for `compileStreaming` and `instantiateStreaming` (https://v8.dev/blog/wasm-code-caching). The loaders of the packages
under `/packages/` read the bytes first and pass them to `WebAssembly.compile`, so every visit starts from nothing.

## Implementation Plan

- `LOADER` in `scripts/package-modules/program.mts` hands the response to `compileStreaming` when the server names the type
  `application/wasm`, and compiles the bytes otherwise, as before. Files are still read from the disk in Node.
- The nine committed loaders in `website/public/packages/` change with it. Their Wasm files stay as they are.
- Accepted when `tests/issue-9462-package-modules.test.ts` passes and the second visit is faster in Chromium.

## Result

Chromium (Playwright), a fresh profile per round, median of three rounds, 2026-12-26. Acorn's package module: loading and
the first parse of a 12 kB file, in ms.

| Loader | visit 1 | visit 2 | visit 3 |
| --- | ---: | ---: | ---: |
| before | 50.5 | 49.4 | 46.8 |
| after | 53.5 | 32.2 | 30.7 |

The first visit is no faster: the difference there is noise.
