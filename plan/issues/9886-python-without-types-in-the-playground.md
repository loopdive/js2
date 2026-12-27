---
id: 9886
title: "Python without types in the playground"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: website, frontend
language_feature: python
goal: ir-full-coverage
sprint: current
depends_on: [9877, 9879]
related: [9550, 9877, 9879, 9883]
---

# #9886 — Python without types in the playground

## Problem

The playground compiles typed Python only ([#9877](./9877-python-in-the-playground.md)). Most Python has no types, and
uses dictionaries, comprehensions, `dataclasses` or a library. The evaluation of #9550 compiles such programs, but only a
script of the repository reaches it, with `--evaluate`.

## Implementation Plan

**Measured first** (2026-12-26, this branch's base): of 14 everyday programs of 3 to 20 lines the typed frontend compiles
two. The evaluation compiles seven of the other twelve, each with CPython's output. `yield`, `try`, `random`,
`collections` and `json` are refused by both.

**Idea.** The typed frontend goes first. If it refuses a program whose files are all Python, the program is evaluated.
What is left of it is typed Python, so `imported/` takes it as it takes any file: both backends, exceptions as errors of
the host, WAT. Only a program that calls a library's kernels, which are C and address the memory, keeps a way of its own.

| Where | What |
| --- | --- |
| `src/compiler/python-modules.ts` | decides, finds the other Python files, gives the residual program to `importedPython` |
| `src/compiler/python-program.ts` | `compileWithKernels`: a `CompileResult` for a program with kernels |
| `src/shared/contracts/native-output.ts` | reads the report of an exception in one place, for `runPython` and for the host of a compiled module |
| `website/playground/` | the example `orders.py` |

| Rejected | Why |
| --- | --- |
| Deciding by the imports | a program without imports needs the evaluation as often |
| Evaluating first | a typed program would run while it compiles |

**Acceptance.** Programs without types run in the playground on both backends; nanoGPT's model runs there on WasmGC and
is refused by name on linear memory; an error names the right file and line; typed programs compile as before; no
second place that reads the report of an exception.

## Result

As planned. `orders.py`, with a dataclass, a dictionary, comprehensions and a `lambda`, prints what CPython prints.

**Limits.** A program that reads nothing from outside runs completely while it compiles, so a long loop takes its time
then: the primes below 100,000 without types took 3.6 s. A loop of more than a million passes is refused. The command
line does not collect the other Python files of a program yet.

**Next:** the modules of Python's own library, from CPython's source.
