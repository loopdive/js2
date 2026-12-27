---
id: 9917
title: "A notebook of Python with PyTorch and TypeScript that compiles to one module"
status: in-progress
created: 2026-12-27
updated: 2026-12-27
priority: medium
feasibility: medium
reasoning_effort: high
task_type: feature
area: frontend
language_feature: python
goal: ir-full-coverage
related: [9504, 9520, 9550, 9883, 9916]
loc-budget-allow:
  - src/compiler.ts
---

# #9917 — A notebook of Python with PyTorch and TypeScript

The demo page `/demos/notebook/`: cells in Python and TypeScript, compiled in the browser to one WebAssembly module.
Python trains a small model on the graphics processor and calls the TypeScript, which draws the result into the page.

## Implementation Plan

1. **One module.** Until now evaluated Python (`torch`) had to be the whole program. Three seams join it to TypeScript:
   - `staged/foreign.ts`: a module that is a TypeScript file. The evaluation leaves the calls of its functions.
   - `imported/join.ts` takes the kernels in C beside the exits to TypeScript; both number their functions together.
     It reuses the facade of imported Python (#9504, #9520).
   - `completeModule`, next to `joinSources`: memory, its start values and the host's kernels are added once all passes
     have run. `compiler/kernel-image.ts` does this for both ways.
2. **The page.** `website/demos/notebook/`: a worker with the compiler, the cells, the output.
3. **A Mac app** from the same notebook.

Acceptance: a joint program prints the same as its two halves under CPython with PyTorch and a JavaScript engine; the
page trains in Chromium with WebGPU and on the CPU without it; imported sibling arms keep one shape.

`src/compiler.ts` grows by the option and its call in the shared end of the pipeline: there is no other place behind all
passes.
