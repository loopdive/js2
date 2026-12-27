---
id: 10039
title: "The page on Python imports compares the ways to run Python in WebAssembly"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: feature
area: website
language_feature: python
goal: ir-full-coverage
depends_on: [9830]
---

# Python in WebAssembly, compared

`/demos/python-import/` compares js2 with Pyodide and regular Python only. Others run or compile Python in WebAssembly too.

## Implementation Plan

- `scripts/python-import/solutions.mts` makes each of them from its published package, in pinned versions, in an ignored
  folder. `measure.mjs` runs them in Node, all on `readings.py` unchanged with the same `measure.py`.
- Programs that cannot be called from JavaScript (RustPython, py2wasm, regular Python) time themselves with `itself.py`,
  which replaces `measure-cpython.py`. The cold time ends with their first output.
- The page gets a second table. `figuresTable` takes the row that warm times are compared with.

Acceptance criteria:

- [x] Every solution runs the unchanged file and calculates the same result as js2.
- [x] All rows are measured on one machine in one run.
- [x] `tests/issue-9518-python-import-page.test.ts` passes with the builds, which are made anew.

## Result

Node 22.24, median of nine fresh processes, 2026-12-27. One round summarizes and smooths 1,000 readings:

| Solution | gzip | Cold | Warm |
| --- | --- | --- | --- |
| js2 | 20.9 kB | 1.35 ms | 8.14 µs |
| Waspy 1.0.0 | 3.4 kB | 0.82 ms | 10 µs |
| py2wasm 2.6.3 | 9,778.0 kB | 120 ms | 596 µs |
| Pyodide 314.0.8 | 6,390.6 kB | 1,940 ms | 358 µs |
| componentize-py 0.26.0 | 5,949.7 kB | 90.5 ms | 344 µs |
| RustPython 0.6.0 | 12,907.5 kB | 211 ms | 1,000 µs |
| MicroPython 1.29.0-6 | 231.4 kB | 30 ms | 1,880 µs |
| Regular Python 3.14.6 | – | 15.3 ms | 163 µs |

- RustPython is compiled from its crate: a build on npm from November 2025 took 1,870 µs.
- componentize-py starts Python while it builds, so its cold time leaves that out. jco makes its component run in Node.
- Waspy: an int beyond 32 bits and an uncaught exception end in a trap.
- Left out: a CPython 3.12 for WASI on npm from 2024 (3,880 µs), since componentize-py has a current CPython; LPython and
  SPy, which want types of their own, so the file could not stay unchanged.
