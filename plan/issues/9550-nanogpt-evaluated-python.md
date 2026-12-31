---
id: 9550
title: "Run nanoGPT's PyTorch model through the shared IR"
status: done
created: 2026-12-25
updated: 2026-12-26
completed: 2026-12-26
priority: medium
horizon: l
feasibility: hard
reasoning_effort: high
task_type: feature
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [9491, 9497, 9520, 9535]
import-cycles-allow:
  - frontend->ir: 53 # 2026-12-25 (#9550): Python (45) and C (42, both with the 35 of main) in one program; nothing in src/ir imports a frontend
  - sccCountOver1: 7 # 2026-12-25 (#9550): the parts of the evaluator call each other as expressions, functions and statements of Python do; no file outside of staged/ joins
---

# Run nanoGPT's PyTorch model through the shared IR

## Problem

The Python frontend takes typed programs only. The project lead wants to see an existing Python program go through our
IR: Karpathy's [nanoGPT](https://github.com/karpathy/nanoGPT) in its PyTorch version, with `model.py` unchanged. It has
no types, builds its modules from a configuration, finds parameters by their names, and needs the parts of PyTorch that
it calls. First on a CPU, later on a GPU.

## Implementation Plan

**Idea.** Everything dynamic in `model.py` depends on the configuration alone, which the program itself contains. So
the compiler runs the program (*staged translation*) and keeps only what depends on values of the run: a small typed
Python program, which the frontend already translates. No new instruction and no change in `src/ir/`.

**Structure.** `src/frontend/python/staged/` for the evaluation; `staged/torch/` for the parts of PyTorch, written in
Python; the kernels in C, compiled by the C frontend ([#9535](./9535-c-frontend.md)) into the same module. What Python and
C programs both need to become a program input moves into `src/frontend/program-input.ts`. The parser is the one of the
typed frontend.

| Rejected | Why |
| --- | --- |
| Dynamic values at run time, as in JavaScript | needed later for programs on their input, but here a model call would pay for each attribute |
| Porting PyTorch | C++ with its own dispatcher and code generators; the program needs about 40 of its functions |

**Acceptance.** `model.py` unchanged; the generated text and the numbers equal PyTorch's for the same seed; what is not
supported is refused with the line, never answered wrongly; typed programs, imported files and C programs compile as
before; an adversarial review.

## Result

`tests/fixtures/python/nanogpt/generate.py` builds the model with random parameters and generates 40 letters: the text is
the same as PyTorch 2's. The module has 50 kB and compiles in 0.8 s. The program that is left has one loop over the
letters, and no class or dictionary.

A model with 10.66 million parameters (nanoGPT's character model) also gives PyTorch's text. Measured 2026-12-25 on
Node 22, one thread: 4.7 s against 0.7 s for PyTorch. The kernels use no vector instructions yet.

**Checked against the originals:** `tests/issue-9550-evaluated-python.test.ts` compares with texts from CPython 3.13 and
PyTorch 2.

**Review.** One with fresh context ran 190 more programs; about 100 of them had another result than the original or ended
in an internal error. The worst: an exception in a loop that stays dropped the loop's code, views of tensors lost their
connection in such loops, a key that a dict has on one of two ways was counted, and kernels wrote integers as floats.
All are fixed or refused now. 404 small programs were compared at the end: each prints and raises what the original
does, or is refused with the line, except for the differences listed in the README of the folder. 38 of those that were
wrong once are tests. The review also found code written several times (entering a key, the length of a range, the walk
over statements, the results of the kernels) and unused code; each of these has one place now.

**Next:** trained parameters, vector instructions, a GPU.
