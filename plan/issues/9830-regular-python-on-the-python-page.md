---
id: 9830
title: "The page on Python imports compares with regular Python"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: medium
horizon: xs
feasibility: easy
reasoning_effort: low
task_type: feature
area: website
language_feature: python
goal: ir-full-coverage
depends_on: [9518]
---

# Regular Python on `/demos/python-import/`

The page ([#9518](./9518-python-import-page.md)) compares js2 with Pyodide, which is CPython in WebAssembly, but not with
the Python people run every day.

## Implementation Plan

- `scripts/python-import/measure-cpython.py`: `measureStart` of the page for CPython. It runs `readings.py` unchanged,
  with the `measure.py` that Pyodide and "list kept in Python" get too.
- `scripts/python-import/measure.mjs` starts it. Its cold time includes the start of the interpreter, as for Pyodide.
- `build.mts` needs `python3.14`, the version that Pyodide 314 has, and notes the exact version.
- `demo.js`: a build without files, as a program that a page cannot load, shows a dash for number and size.

Acceptance criteria:

- [x] All rows are measured on one machine in one run.
- [x] CPython calculates the same result as the builds.
- [x] `tests/issue-9518-python-import-page.test.ts` runs the committed builds, which are made anew here.

## Result

Node 22.24, Python 3.14.6 (python-build-standalone), median of nine fresh processes, 2026-12-26. One round summarizes and
smooths 1,000 readings. The builds are made anew with
the compiler of today, which makes them smaller and faster than those of #9518. That needs the fix of #9829.

| Build | Cold | Warm |
| --- | --- | --- |
| JavaScript | 1.19 ms | 7.68 µs |
| js2, TypeScript alone | 4.67 ms | 75.4 µs |
| js2, TypeScript and Python | 4.54 ms | 67.6 µs |
| The same on linear memory | 4.08 ms | 69.1 µs |
| js2, list kept in Python | 1.79 ms | 8.14 µs |
| Pyodide, list kept in Python | 2,010 ms | 322 µs |
| Regular Python, no js2 | 19.1 ms | 146 µs |
