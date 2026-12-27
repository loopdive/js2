---
id: 10094
title: "Python programs import packages from PyPI"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: frontend
language_feature: python
goal: ir-full-coverage
depends_on: [9550, 10018]
---

# Python packages

Thomas, 2026-12-27: take popular Python packages and see whether js2 compiles them.

Measured 2026-12-27 on main ef1956a9b, with 41 packages from PyPI and transformers 5.27.1: 4,674 of 5,374 files parse. Of 32
small programs that use one of them each, none ran. 14 of them stopped at an import inside of the package
(`from .core import encode`), and `from .more import *` bound a variable `*`, so `more_itertools.chunked` raised an
`AttributeError` that Python does not raise.

## Implementation Plan

Imports of evaluated programs (`src/frontend/python/staged/`) get a module of their own, `imports.ts`, taken out of
`statements.ts` and `program.ts`:

- `from .x`, `from ..x`, `from . import x` in files of the program, with `__package__`. The library's own rule becomes this one.
- `from x import *`, with and without `__all__`.
- A module that does not exist raises `ModuleNotFoundError` or `ImportError`, which packages catch. One of Python's own
  (`standard/names.ts`) that is missing here stays a refusal where the program uses it.
- `moduleFinder` in `src/compiler/python-files.ts` is the one place that knows which file a module is in: `a/b/__init__.py`,
  `a/b.py` or a folder `a/b/`. The command line and `compileMulti` both use it, in the place of two copies.
- `pnpm run python <file> --evaluate --packages <folder>` takes the folder that `pip` or `uv` installs into.

Acceptance criteria:

- [x] Each program of the test prints what CPython 3.13 prints for the same files.
- [x] The tests of evaluated Python, of the playground and of `random` pass.
- [x] Quality: `statements.ts` and the finders lose the code that moved; no second rule for relative names.

## Result

`tests/issue-10094-python-packages.test.ts`. All 32 programs now get past the imports inside of their package. What
stops them next: missing syntax (`bytes`, complex numbers, names with two underscores, `else` behind a loop) in 16, and
parts of Python's library (`re`, `typing`, `functools`, `itertools`, `os.path`) in the others.

Known difference: a package with a part in C, which js2 cannot load, looks as if that part was not installed. `yaml` then
uses its Python code, as it does on a machine without libyaml.
