---
id: 9261
title: "Playground: compile on the IR path, for WasmGC or linear memory"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: medium
task_type: feature
area: website, tests
goal: ir-full-coverage
sprint: current
related: [8059, 9167, 9168, 9177, 9181, 9195, 9212]
---

# #9261 — the playground on the IR path

## Problem

The playground compiled with the old path. Decided by the project lead (2026-12-25): the website lets a visitor choose
between WasmGC and linear memory, and no longer offers the old path. The development server did not start either: its
stand-in for the compiler bundle lacked exports, and modules of Node were left in it.

## Implementation Plan

- `website/playground/main.ts` compiles with `ir: true` for the selected backend.
- `website/playground/backend-switch.ts`: the switch, with the names and the `?backend=` of the website (#9212). It
  switches in place, because a reload would lose the text in the editor.
- `standalone-embedder.ts` gives a program an element as its page (#9168) and the clock (#9195), and wraps its exports.
  What it did itself is gone: the facade of an element, timers, and the text of errors.
- `vite-plugin-compiler-bundle.ts` reads the names that the playground imports from its files, so the list cannot go
  stale, and replaces every module of Node.
- Two files of `src/codegen/` imported TypeScript in their own way, which has no value in a browser. They use
  `ts-api.ts` like the rest.

## Acceptance criteria

- Every example runs in a browser on WasmGC, and on linear memory or with a message that says why not.
- WAT, hex view, treemap, highlighting between source and WAT, benchmarks and downloads work on both.
- Quality: one embedder for both backends, no list of names to keep up to date.

## Result

`tests/playground-example.test.ts` and `tests/playground-full.test.ts` run every example on both backends.

Checked in Chromium on 2026-12-25, on the development server; the built site loads and runs the calendar on both. All 12
examples run on WasmGC. On linear memory `js/async.ts` does not, because async exports are missing there. The benchmark
cards show for the first time since #8059.

Not solved here:

- `setTimeout` does not wait on the IR path yet, so `js/async.ts` prints "took ~0ms".
- The AST tab cannot load its parser: `website/public/acorn/acorn.wasm` was built for the removed JavaScript host. The
  same happens on main.
- `performance` is missing on the IR path; the benchmark cards use `Date.now()`.
- On linear memory, an error that top-level code throws shows as `[object WebAssembly.Exception]`: a linear module has
  no exports to read it with.
