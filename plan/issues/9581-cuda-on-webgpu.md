---
id: 9581
title: "CUDA on WebGPU: Karpathy's train_gpt2.cu through the shared IR"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: l
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: cuda
goal: ir-full-coverage
sprint: current
related: [9535, 9561, 8599]
import-cycles-allow:
  - frontend->ir: 54 # 2026-12-25 (#9581): with the C and Rust frontends below it; a frontend builds IR, and nothing in src/ir imports it, so no cycle of files grows
loc-budget-allow:
  # 2026-12-25: +2, the memory space of memory.load/store; the kind gate reads all instructions from this file.
  - src/ir/core/nodes.ts
  # 2026-12-25: +26, the same as a parameter of the two memory methods, which prettier spreads over lines.
  - src/ir/builder.ts
---

# CUDA on WebGPU

## Problem

The project lead asked for Karpathy's GPT in C, which is partly CUDA, on our IR, with CUDA's imports replaced by ones
that also work on Metal. #9535 did the C version. This is `train_gpt2.cu`: about 1,900 lines of C++ with 25 kernels,
cuBLAS and CUDA's runtime.

## Implementation Plan

**clang is the front half.** The program is C++ with templates and part of the standard library. clang reads CUDA without
NVIDIA's software once it has headers, and writes LLVM's text for a 32-bit machine, once for the main processor and once
for the GPU.

**`src/frontend/llvm/`** turns that text into the IR. It reuses the arithmetic of `../rust/numbers.ts`, the nesting of
jumps of `../flow.ts`, and the memory, start-up and library of C (`CModule`). One function translator serves the main
program and the kernels; what differs is a `FunctionHome`.

**`src/frontend/cuda/`** has what is CUDA's: the kernels, the runtime in C on nine host functions, and `phases.ts`.
WebGPU wants all threads of a group at the same barrier, CUDA does not. Where a kernel does not visibly keep to that,
its threads run in rounds with one barrier.

**`src/ir/backend/wgsl/`** writes a function of the IR as a compute shader and knows nothing of CUDA or LLVM, so that
kernels from another source (#8599: loops proven parallel) can use it. The core gains a memory space on
`memory.load/store`.

**`scripts/webgpu/`** is the host for Node.js, `scripts/cuda-toolchain/` the headers, `pnpm run cuda` the command.

The imports of the module `webgpu` are a platform interface as WASI's are. They are numbers and addresses only, and no
JavaScript semantics depend on them, so this is not the JS-host lane.

**Acceptance.**

1. `train_gpt2.cu` runs unchanged and trains with the losses and gradients of `train_gpt2.c`.
2. A test program with every way in which threads work together agrees with the main processor.
3. What is not supported is refused with its place.
4. JavaScript output stays byte-identical.
5. Code quality: one concern per module, tables instead of repeated branches, no function near the size budget.

## Result

Measured on 2026-12-25 with clang 18, Node 24 and WebGPU's software driver (Dawn 0.6.2 on Mesa's llvmpipe); there is no
GPU on this machine, so nothing here says how fast it is on one.

- A model with 2 layers, 4 heads, 64 channels and 5,000 tokens, 4 × 64 tokens a step. The reference is the C version
  compiled by clang, with the gradient clipping and `beta2` of the CUDA version. Losses of 11 steps differ by at most
  0.000006, the validation loss (8.533712) not at all in the digits printed. The gradients of the first step agree in all
  16 tensors to the 6 digits printed.
- `tests/fixtures/cuda/kernels.cu`: 8 checks, none wrong.
- 26 kernels, 8 s to compile, of which clang takes most.

An adversarial review with fresh context found nine ways to a silent wrong result outside of `train_gpt2.cu`: constructors
of variables that never ran, structs as kernel arguments, exchanges of integers, device memory across a barrier, NaN tests,
powers of negative numbers, floats that do not fit an integer, managed memory, asserts. All but the last are fixed or
refused, and those with a value to compare are in `kernels.cu`; that asserts in kernels are not checked is documented. Its
findings on duplicates and dead code are fixed too, except one: `numbers.ts` and `integers.ts` still lie in
`src/frontend/rust/`, because the pull request that adds them is open. They move next to `machine-code.ts` after it lands.

Not done: the matrix product runs in rounds although its loops are the same for all threads, which costs barriers;
an analysis that sees this is the next step for speed. The GELU that cuBLAS can add to a product is refused, so the
program calls its own kernel for it, as it does without that option.
