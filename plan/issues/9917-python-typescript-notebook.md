---
id: 9917
title: "A notebook of Python with PyTorch and TypeScript that compiles to one module"
status: done
completed: 2026-12-27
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

## Results (2026-12-27)

- The page trains 1,251 parameters for 600 steps in Chromium in a cloud container: 24 s with WebGPU on its software
  driver, 10 s on the CPU without WebGPU. Compiling takes 4.0 s, the module has 556 to 569 kB. On Thomas's Mac the graphics
  processor needs 2.0 s (#9937).
- PyTorch's compiled kernels (#9905) are in joint modules too. `random_integers` is new among them, for `torch.randint`.
- Its printed text is that of PyTorch 2.15.0 (`tests/fixtures/python/training/notebook.txt`).
- The slider and the drawing work during the training. Without WebGPU that needs JavaScript Promise Integration
  (`page-breaks.ts`); a browser without both shows only the end.

## Limits

- The cells are one program: a run starts from the first one, and no value outlives it.
- `torch` is the part that #9883, #9887 and #9916 bring. What is missing is an error with its name.
- A module with PyTorch's compiled kernels has no source map.
