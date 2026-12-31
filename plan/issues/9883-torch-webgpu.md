---
id: 9883
title: "PyTorch programs run on the graphics processor through WebGPU"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: l
feasibility: hard
reasoning_effort: high
task_type: feature
area: frontend
language_feature: python
goal: npm-library-support
related: [9550, 9535, 9529, 9879]
---

# PyTorch programs run on the graphics processor

## Problem

Evaluated Python (#9550) runs nanoGPT's unchanged `model.py`, with kernels in C on one thread. The project lead wants a
PyTorch example with WebGPU in the playground. A browser reaches the graphics processor only through WebGPU, whose
answers a program has to wait for.

## Implementation Plan

**Idea.** As in PyTorch, a tensor has a device, `.to(device)` moves it, and an operation runs where its tensors are. The
program is evaluated at compile time, so the device of each tensor is known then: a call of `kernel_linear` becomes one
of `webgpu_linear`, with the same parameters, and the program that is left has no test of a device.

- `torch.accelerator` answers what the compile option `accelerator` says, so that a page asks its browser first and the
  usual line `device = torch.accelerator.current_accelerator() if torch.accelerator.is_available() else "cpu"` works.
- All tensors on the graphics processor lie in one buffer, whose addresses the program gives out itself, as in memory. A
  kernel is a function in C that fills in the arguments of a shader (`staged/torch/webgpu/kernels.ts`,
  `shaders.ts`). Five functions of the host are enough: start, reserve, run, write, read.
- **Waiting.** Only `read` waits: the other calls line up in the queue of the device. The module stops there through
  JavaScript Promise Integration, so neither the program nor the compiler knows of promises.
- The host is `src/runtime/webgpu-kernels.ts`, and `src/runtime/python-run.ts` starts a program. A page can load both
  without the compiler.

**Reused.** The C frontend for the kernels, the residual program, `placeHost` (was: WASI only), `connectHosts` (was: a part
of `addressed-command.ts`), the shape macros of `torch/kernels.ts`.

| Rejected | Why |
| --- | --- |
| Choosing the device per operation, unseen | each result that is read costs a round trip; PyTorch's own way is explicit |
| WebGPU for plain NumPy or Python loops | WGSL has no 64 bit floats |
| Asyncify instead of Promise Integration | makes the whole module larger and slower; all current browsers have the latter |

**How close.** WGSL allows other rounding of `exp`, `tanh` and division, and sums run in another order. The rule: as close to
PyTorch's CPU results as `torch.testing.assert_close` asks for single floats (1.3e-6 relative, 1e-5 absolute).

**Acceptance.** `model.py` unchanged writes the same text on both devices; each operation is within the rule above; a
program without a graphics processor imports nothing of the host; the modules of programs on the CPU keep their bytes;
unsupported things are refused with the line.

## Result

- nanoGPT with random parameters writes the text of PyTorch 2.15 on the CPU and on the graphics processor, also with
  10.65 million parameters.
- `tests/fixtures/python/torch-webgpu/operations.py` has each operation, with PyTorch 2.15's numbers. Both devices are
  within the rule.
- `generate.py` for the CPU has 51,981 bytes, as before.
- Products run on blocks of 4 by 4 elements where the sizes allow it. A product of 200x384 by 384x1536 took 0.053 ms on
  an Apple graphics processor (Chromium 156, 2026-12-26), against 0.30 ms one element at a time.

**In CI** the programs are compiled for the graphics processor but run on the CPU, because the runners have no browser.
With `JS2_CHROMIUM=<path>` the test file also runs them in Chromium on its software driver.

**Not there yet:** gradients, `topk` and random numbers on the graphics processor (they go through the CPU), PyTorch's
own Python files instead of ours, vector instructions on the CPU.
