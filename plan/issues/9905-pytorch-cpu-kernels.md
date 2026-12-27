---
id: 9905
title: "Python: torch's CPU kernels from PyTorch's own C++ and XNNPACK"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: performance
area: frontend
language_feature: python
goal: npm-library-support
related: [9550, 9883, 9887]
---

# torch's CPU kernels from PyTorch's own C++ and XNNPACK

## Problem

A GPT with 10.65M parameters took about 1,070 ms per letter on the CPU, PyTorch 2.9.1 takes 53 ms on one core of the same
container. Our kernels in C calculated one number at a time. The project lead wants the original source where possible: "C can
be compiled to wasm".

## Implementation Plan

1. **Compile once.** `scripts/build-pytorch-kernels.mts` compiles PyTorch's unchanged files with clang to one relocatable object,
   reads it with the linker's reader (`src/link/reader.ts`) and writes the functions that our kernels need, with their links and
   data, to `staged/torch/generated/pytorch-kernels.ts`. Our own C frontend can't read C++, and clang must not be needed to
   compile a Python program.
2. **Join.** `src/link/compiled-functions.ts`: a function of the C kernels named `__pytorch_*` is a stub like one of the
   host. Those reached are added to the finished module, their data gets addresses in the program's memory, their links are
   filled in, and they share the stack pointer.
3. **Remove** our own matrix product, softmax, GELU, error function and layer norm.
4. **XNNPACK** for the matrix product, since PyTorch's plain one holds no sums in registers.

## Acceptance criteria

- Same letters from nanoGPT, and numbers within `torch.testing.assert_close` of PyTorch's.
- A program holds only the kernels that it calls; one without them is unchanged.
- One module for joining, which knows nothing of PyTorch; no kernel twice.

## Result (2026-12-27)

Cloud container, 10.65M parameters, 200 letters of context, Node 25, two runs each:

| | 1 letter with the start | 21 letters | per further letter |
| --- | --- | --- | --- |
| Our kernels in C | 1,896 ms | 23,391 ms | 1,070 ms |
| PyTorch's C++ | 1,254 to 1,316 ms | 9,319 to 9,331 ms | 405 ms |
| with XNNPACK's matrix product | 1,074 to 1,086 ms | 5,736 to 5,767 ms | 235 ms |
| PyTorch 2.9.1, 1 core / 4 cores | | 1,109 / 436 ms | 53 / 21 ms |

- The program grows from 55 KB to 81 KB; layer norm is 13 KB of that.
- XNNPACK's block of five rows and eight columns is slower than PyTorch's product below four rows if the columns have to be
  gathered first, so `multiply` keeps PyTorch's for those.
- Attention multiplies whole matrices now, not row by row.

Still slower than PyTorch: Wasm's SIMD has 4 numbers per step (PyTorch's 8 or 16 here) and no fused multiply-add without
relaxed SIMD, and the program uses one core.
