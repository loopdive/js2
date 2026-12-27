---
id: 9916
title: "PyTorch programs train: autograd and optimizers in evaluated Python"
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
related: [9550, 9883, 9887, 9905]
---

# #9916 — PyTorch programs train

`torch` in js2 calculated forwards only. A program can now train its model: `loss.backward()`,
`torch.no_grad()` and the optimizers SGD, Adam and AdamW, on the CPU and with WebGPU.

## Implementation Plan

- The graph of a calculation is known when the program compiles. So a tensor holds the step that made it as an
  object of the evaluation, `backward()` walks that graph at compile time, and only the calls of kernels are left.
- `torch/gradients.ts`: recording, `no_grad`, the walk. `torch/tensors.ts` and `torch/operations.ts` record each
  operation next to its calculation. `torch/optimizers.ts`: the optimizers.
- `torch/training-kernels.ts` (C) and `torch/webgpu/training.ts` (WGSL): the kernels that only training needs, with the
  same parameters on both devices.
- A loop finds out which values differ between its passes. A value that is None in some of them is now unclear behind
  the loop instead of an error.

Acceptance: the outputs of the test programs are PyTorch's within the tolerance of `torch.testing.assert_close`, on both
devices; nanoGPT's `model.py` trains unchanged.

## Results (2026-12-27, PyTorch 2.15.0 on the CPU as the reference)

| program | greatest relative difference, CPU | WebGPU (Chromium's software driver) |
| --- | --- | --- |
| gradients of all operations | 3.0e-7 | 3.9e-6 |
| classifier of three spirals, 320 steps | 1.2e-7 | 2.0e-6 |
| nanoGPT, 100 steps, then a text | 2.4e-7, same text | 9.5e-7, same text |

## Limits

- A tensor that a loop assigns for the first time cannot be used behind the loop: the compiler says so.
- `create_graph`, hooks and gradients of gradients are missing.
- A bound of a slice that was changed in place (`j = i + 4; j += 1; x[i:j]`) stops the program with an error.
- `backward()` through a part of a graph for the second time is always an error; PyTorch allows it where nothing was
  saved, as in a sum.

## After the merge of 2026-12-27

- Counting the steps of each parameter had made the training loop of the notebook 601 copies of its body (2,817 kB
  instead of 456 kB): two values that start alike shared one variable, and the evaluation gave up when they differed.
  `Joiner.follow` now gives the second one a variable of its own.
- `known.ts` copied all known variables at each assignment and `Residual.inside` at each block. Both share them now:
  the unrolled notebook compiled in 19 s instead of 128 s, to a module of the same size.
