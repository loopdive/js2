---
id: 9879
title: "Python: several libraries behind evaluated programs, not only torch"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: frontend
goal: npm-library-support
related: [9550]
---

# Several libraries behind evaluated Python programs

## Problem

Evaluated Python (`src/frontend/python/staged/`, #9550) knew one library. `program.ts` asked the table of `torch` for
every import, `kernels.ts` and `support.ts` read the C text of `torch`, and that text also held the memory that any
library with arrays needs. NumPy, and PyTorch on WebGPU, need the same path.

## Implementation Plan

- `staged/libraries.ts`: a library is its modules in Python and its kernels in C. One list, and `libraryWith(name)`,
  which also tells a caller such as the playground whether evaluated programs have a module.
- `staged/memory-kernels.ts`: the memory, moved out of `torch/kernels.ts` unchanged.
- `staged/standard/`: `dataclasses`, moved out of `torch/library.ts` unchanged.
- `residualProgram` also gives the C of the libraries that were imported. `KernelCode` takes these texts, and
  `cUnits` of the C frontend takes several files, which C programs already are.

Reused: `CModule` already links several translation units. Removed: the table of `torch` as a special case in three files.

## Acceptance criteria

- The modules of `evaluated/language`, `evaluated/tensors` and `nanogpt/generate` have the same bytes as before.
- No file outside `staged/libraries.ts` decides which libraries exist.

## Result

Same bytes (SHA-256) for all three programs before and after, and the 57 tests of
`tests/issue-9550-evaluated-python.test.ts` pass.
