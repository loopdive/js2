---
id: 10103
title: "Python that js2 cannot compile runs in CPython's interpreter, and the compiler says so"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: feature
area: frontend
language_feature: python
goal: ir-full-coverage
depends_on: [10094]
---

# CPython's interpreter as the fallback

Thomas, 2026-12-27, asked whether js2 should run Python that it can't compile yet in Python's own interpreter: "yes but not
silently". Measured before, with imports inside of packages working (#10094): of 32 small programs that use one popular
package each, js2 runs none.

## Implementation Plan

- `scripts/cpython-interpreter/` compiles CPython 3.14.6 for WASI with a file system of its own, so that the module needs
  nothing but js2's imports for time and random bits.
- `src/link/stored-memory.ts`: a module that goes on from the memory of a running one.
- `src/compiler/python-interpreter/`: `instance.ts` runs the interpreter in the compiler, `packages.ts` finds the packages
  that a program can import, `program.ts` puts them together, keeps loaded packages and words the report.
- `scripts/run-python.mts` uses it where js2 refuses a program. Its host is `runPython`, as for each Python program.

Acceptance criteria:

- [x] A refused program runs, and the compiler names the file, the place, the reason and the packages. An option refuses it.
- [x] What js2 compiles keeps its bytes: no code of the frontend or the IR changes.
- [x] Loaded packages can be stored and used again; the same input gives the same bytes.
- [x] An import whose result depends on the time or on random bits is not stored.
- [x] Quality: no second way to start a Python program or to read its output.

## Result

29 of the 32 programs print what regular Python prints (`attrs`, `click`, `jinja2`, `networkx`, `requests`, `sympy`,
`yaml` and others). Numbers: [ADR-0026](../../docs/adr/0026-interpreter-for-python-that-does-not-compile.md).

Open, each its own issue: parts of packages in C, such as `regex`, which `transformers` needs; the same in `compileMulti` and in
the playground; a smaller library; compiled functions inside of an interpreted program.
