---
id: 9920
title: "Python: torch's heavy kernels as functions of the host, on the program's memory"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: frontend
language_feature: python
goal: npm-library-support
related: [9550, 9883, 9905]
---

# torch's heavy kernels as functions of the host

## Problem

Inside of WebAssembly, PyTorch's kernels have vectors of four numbers and one core. The project lead asked to keep the Python
program in WebAssembly while "the calls to the libraries like PyTorch, the native code goes to the native side".

## Implementation Plan

1. **Compiler.** The kernels that #9905 puts into the module are stubs until the module is finished, as the functions of the
   graphics processor's host are. `compileEvaluatedPython(…, { hostKernels: true })` leaves those of `HOST_KERNELS` to the host, with
   the parameters they have already: addresses and sizes. Random numbers stay inside, since they have a state and are fast.
2. **Host.** `examples/python-wasmtime-host/`: Wasmtime in Rust, the kernels through PyTorch's C++ interface on tensors that
   point into the program's memory. The host checks every address and size first.
3. **Measure** against PyTorch from Python, and the crossing by itself.

## Acceptance criteria

- The program imports the kernels it uses of five, and nothing else. A program without the option is the same as before.
- Same letters from nanoGPT. An address or a size outside of the memory ends the program.
- One place decides what is inside and what is the host's.

## Result (2026-12-27)

GPT with 10.65M parameters, 200 letters of context, 21 letters with the making of the model, cloud container with AVX-512, two runs:

| | 1 core | 4 cores |
| --- | --- | --- |
| Python 3.13 with PyTorch 2.15 | 1,123 / 1,228 ms | 485 / 555 ms |
| Wasmtime 52 with host kernels | 1,354 / 1,362 ms | 680 / 699 ms |
| all inside (#9905), Node 25 | 5,143 / 5,143 ms | |

- Wasmtime compiles the program in 69 to 87 ms at each start; that is not in the table.
- One crossing takes 20 ns with the checks of a matrix product (10 million calls of an empty kernel). The 3,213 calls of the
  21 letters take 1,069 ms on one core, so that the crossings are less than 0.01% of the time.
- The rest, about 150 ms without the making of the model, is the program itself, on one core: sums of tensors, transposing.

Not done: a run on macOS, a build of the host without an installed PyTorch.
