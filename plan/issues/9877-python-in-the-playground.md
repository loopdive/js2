---
id: 9877
title: "Python in the playground, and examples with several files"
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
related: [9261, 9491, 9504, 9518, 9520, 9550]
---

# #9877 — Python in the playground

## Problem

The website shows Python only on a page with finished builds. The project lead wants visitors to write Python in the
playground, alone and imported from TypeScript. The playground knows programs of one file, apart from the benchmarks,
whose shared file it treats specially in six places.

A Python file that starts a program compiled only by accident. `__name__` was `__main__` in imported files too, a
program that ends in `raise` was refused with an unrelated message, importing TypeScript from it crashed the compiler,
and a function `main` was taken for one that the host has to call.

## Implementation Plan

- `src/compiler/python-modules.ts`, `src/frontend/python/`: the starting file and its name. No new path: the file is
  imported as a TypeScript module, as in every program with Python.
- `website/playground/program.ts` (new): the program in the editor. Its files, the bar that switches between them, the
  call of the compiler, Python's errors at their place, and Python's types for the editor's own TypeScript checks.
- `website/playground/examples.ts` (new): the list of examples as data. `programs/` holds those that the gates over `examples/` cannot compile file by file. The Node, NumPy and PyTorch examples add rows.
- `website/playground/main.ts` loses the list, the special cases of the benchmarks' shared file and three functions that
  nobody called. Benchmarks are programs of two files.

Acceptance criteria:

- [x] Both examples run on WasmGC and on linear memory; `primes.py` prints what regular Python prints.
- [x] What js2 does not support in Python is marked at its line, in its file.
- [x] The Python frontend loads only for a program with Python.
- [x] Quality: one kind of program in the playground; `main.ts` gets shorter.

## Result

Checked in Chromium on 2026-12-26, on the development server and on the built site: both examples on WasmGC and
linear memory, the calendar, a benchmark, errors, switching between files, a phone-sized window.

- The browser loads two more files for a program with Python: 25 kB with gzip (`vite build`, 2026-12-26).
- A build in the browser takes 2.0 to 2.7 s for `primes.py` and 1.1 to 2.7 s for the two-file example, much of it once
  per visit.
- `?example=python/primes.py` opens an example.

Not part of it: programs without types, which use `src/frontend/python/staged/` (NumPy, PyTorch). They follow.
