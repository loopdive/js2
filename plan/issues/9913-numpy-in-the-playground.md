---
id: 9913
title: "NumPy example in the playground"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: feature
area: website
language_feature: python
goal: ir-full-coverage
sprint: current
depends_on: [9898, 9890, 9886]
related: [9877, 9550]
---

# #9913 — NumPy example in the playground

## Problem

Programs with NumPy compile ([#9898](./9898-python-numpy.md)) and the playground runs Python programs without types
([#9886](./9886-python-without-types-in-the-playground.md)), but no example shows it.

## Implementation Plan

| Where | What |
| --- | --- |
| `programs/python/numpy-temperatures.py` | the common part of NumPy on a small table: arithmetic, `axis`, a slice, a mask, broadcasting, `@` |
| `website/playground/examples.ts` | its row |
| `website/playground/wasm-treemap.ts` | the byte view ends |

The file is not called `numpy.py`: Python itself would then import the example instead of the library.

**Acceptance.** The example prints in the playground what NumPy on CPython prints. (With linear memory it is refused by name, like PyTorch: the kernels of libraries compile for WasmGC only.)

## Result

As planned. The byte view of the module held up the page for good: `parseWasmSpans` does not know references, exceptions
and types with fields, takes other bytes for a count, and then repeated something a billion times. Its loops now end with
their section or function body, and each body starts where the one before it ends. It still shows wrong names for such
instructions.

| 2026-12-27, one container with 4 cores, Node 25, NumPy 2.5.3 on CPython 3.13 | js2 | NumPy |
| --- | --- | --- |
| The example: compile it | 3.2 s | |
| The example: load the library | in the file | 104 ms |
| The example: run it | 3 ms | 1.3 ms, the first time 7.6 ms |
| The example: files | 156 KB, 48 KB with gzip | 79 MB installed |
| 300 times `y = x * 2.0 + 1.0; z = np.sqrt(y * y + 1); z.sum()` on 100,000 numbers | 334 ms | 115 ms |

NumPy's loops are written for the processor's vector instructions; js2 compiles the plain loop.
