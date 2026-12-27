---
id: 9890
title: "PyTorch with WebGPU in the playground"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: website, compiler
language_feature: python
goal: ir-full-coverage
sprint: current
depends_on: [9883, 9886]
related: [9550, 9529, 9887]
---

# #9890 — PyTorch with WebGPU in the playground

## Problem

PyTorch programs run on the graphics processor ([#9883](./9883-torch-webgpu.md)), and the playground runs Python programs
with `torch` ([#9886](./9886-python-without-types-in-the-playground.md)), but only on the CPU: `compile` has no way to ask
for a device, and the playground neither provides one nor waits for it. A program also cannot measure its time.

## Implementation Plan

| Where | What |
| --- | --- |
| `src/index.ts`, `src/ir-option/compile.ts` | `webgpu: true` also for a program that starts with a Python file |
| `src/compiler/python-program.ts` | the result names what the program asks its host for, as that of any other program does |
| `src/capability-registry.ts`, `src/host-import-policy.ts` | the capability `webgpu-kernels` |
| `staged/standard/time.ts` | `time.time`, `perf_counter`, `monotonic` from the clocks that JavaScript programs ask for |
| `website/playground/graphics-device.ts` | the browser's device, asked for once |
| `website/playground/standalone-embedder.ts` | provides it, starts the program so that it can wait, shows what it printed meanwhile |
| `programs/python/torch-webgpu/` | nanoGPT's `model.py`, unchanged, and a program that writes with it on both and prints the times |

**Rejected:** compiling twice, for a browser with and one without WebGPU, and choosing at the start. The playground asks
the browser first, so one module is enough.

**Acceptance.** The example writes PyTorch's text on the CPU and on the graphics processor; the page says which one ran;
without WebGPU it runs on the CPU and says so; a program compiled for a device is refused by name on a host without one;
other programs keep their bytes; no second copy of the code that starts a program with kernels.

## Result

As planned. The model has 3.17 million parameters and writes 40 letters. The text is that of PyTorch 2.15, on both.

| Milliseconds, one container without a graphics processor, 2026-12-26 | |
| --- | --- |
| js2 on the CPU | 1471 to 1491 |
| PyTorch 2.15 on the CPU, several threads | 280 |

With a software driver instead of a graphics processor the times of WebGPU say nothing, so none are here.

**Found on the way.** A function of the host that a C program declares could only answer an `i32`; `capability-registry.ts`
read the signature of an import wrongly in a module with recursive types.

**Limits.** The CPU part holds up the page while it runs. What a program can do without input is done while it compiles,
and `time` does not count that.
