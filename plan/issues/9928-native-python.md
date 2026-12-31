---
id: 9928
title: "Python: evaluated programs with torch as native programs"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: backend
language_feature: python
goal: npm-library-support
related: [9357, 9550, 9905, 9920]
---

# Evaluated programs with torch as native programs

## Problem

The project lead asked how a program with `torch` stacks up against "native compiled" and "the original Python version". It could
not be compiled natively: "a program that addresses memory itself cannot make objects" on the linear backend, because the
kernels' arrays and the objects' allocator both make the one memory grow, and each takes what it gets for a continuation of its own.

## Implementation Plan

1. **Linear backend.** `BumpAllocator` can have a fixed room (256 MB, pages that nothing touches cost nothing) behind the static
   data. A program that addresses memory itself gets that, and its own code alone makes memory grow.
2. **Native.** `buildExecutable` learns two things that no command needs: a start for Python programs, which takes the text and
   the exception as `src/runtime/python-run.ts` does (`src/native/python-c.ts`), and a library of C functions that answer the
   imports of one module, with the memory as their first parameter.
3. **PyTorch.** `scripts/native-torch/` compiles the kernels of `examples/python-wasmtime-host/` for that. No second copy of them.

## Acceptance criteria

- The suite of #9550 passes on linear memory with the texts of Python and PyTorch.
- Programs that address no memory themselves, and commands, are compiled as before.

## Result (2026-12-27)

GPT with 10.65M parameters, 200 letters of context, 21 letters with the making of the model, cloud container with AVX-512, by turns.
All write the same letters.

| Whole process, three runs | 1 core | 4 cores |
| --- | --- | --- |
| Python 3.13 with PyTorch 2.15 | 2,572 to 2,753 ms | 1,900 to 2,070 ms |
| `--native --native-torch` | 1,466 to 1,478 ms | 819 to 865 ms |
| `--native`, PyTorch's and XNNPACK's kernels for WebAssembly | 3,931 to 4,320 ms | |

| Without the start, two runs | 1 core | 4 cores |
| --- | --- | --- |
| Python, without the import of `torch` (about 1.3 s) | 1,103 / 1,123 ms | 467 / 472 ms |
| `--native --native-torch`, without loading PyTorch's library (about 0.25 s) | 1,185 / 1,186 ms | 538 / 564 ms |

The native program without PyTorch has 228 KB and needs nothing installed. It is slower because its kernels are written for
vectors of four numbers.

Not done: macOS, `--native` in the `js2` command for Python files, text that appears while the program runs.
