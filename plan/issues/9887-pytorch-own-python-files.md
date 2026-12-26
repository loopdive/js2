---
id: 9887
title: "Python: torch.nn from PyTorch's own files, with the generators and special methods they need"
status: in-progress
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: l
feasibility: hard
reasoning_effort: high
task_type: feature
area: frontend
language_feature: python
goal: npm-library-support
related: [9550, 9879, 9883, 9885]
---

# torch.nn from PyTorch's own files

## Problem

Our `torch.nn` is a short version of our own (`staged/torch/{modules,functions,initialization}.ts`). The project lead wants
the original source wherever js2 can take it: every module, message and corner case is PyTorch's then, and a program that
uses a part we never wrote needs only the operations below it.

## Implementation Plan

1. **Python.** Of the 14 files of `torch/nn` and `torch/optim` that models need, the parser took 10 (measured 2026-12-26,
   PyTorch 2.15). Missing: `yield`, `nonlocal`, `metaclass=`, `:=`. The evaluation lacks `__setattr__`, `__getattr__`
   behind `super()`, `__dict__` and `__new__`.
   - `staged/generators.ts`: a function with `yield` runs up to the next value when somebody asks. Only statements that
     contain a `yield` need code of their own; all others run as before.
   - `Scope` knows the names of `nonlocal` beside those of `global`, and where `:=` in a comprehension writes.
2. **Files.** PyTorch's files lie unchanged in a folder with its licence and notice. What they import from Python's library
   and from `torch._C` is ours and small.
3. **Remove** the parts of our own `torch.nn` that the originals replace.

## Acceptance criteria

- Programs with the new syntax print and raise what CPython 3.13 does (`evaluated/programs.txt`).
- nanoGPT and `torch-webgpu/operations.py` give the same results as before on both devices.
- No copy of a class or function of PyTorch in our own words where its file is used.
