---
id: 10148
title: "Packages in Rust in Python programs: tokenizers, pydantic, tiktoken"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: m
feasibility: hard
reasoning_effort: medium
task_type: feature
area: frontend
language_feature: python
goal: ir-full-coverage
depends_on: [10140]
---

# Packages in Rust

The step after #10140 towards `transformers`, whose tokenizers are a library in Rust.

## Implementation Plan

- `scripts/cpython-interpreter/extension.py` sets cargo's variables, so that maturin and setuptools-rust build for WASI without
  a rule for either. `compiler.sh` links, as for C++. Rust's own library is compiled with the package, because the finished
  one has code that cannot be moved. Cargo takes the newest `libc`, since older ones lack a type that `pyo3` uses.
- Rust calls WASI by its names in `wasi_snapshot_preview1`. `files.c` exports what the interpreter has under these names, and
  `src/link/shared-libraries.ts` looks an import of another module up as `<module>.<name>`.
- `pthread_create` says that there are no threads, not that there are none at the moment. Pools of threads then work alone.
- `abort` lets Python report and write what was printed. `runPython` gives Rust's message as the error.

Acceptance criteria:

- [x] `tests/issue-10148-python-rust.test.ts`: random bits, files, no threads, a panic.
- [x] `tokenizers`, unchanged, prints what it prints in regular Python, also inside of `transformers`.
- [x] Quality: no rule for a package, and one command for C, C++ and Rust.

## Result

Measured 2026-12-27, one small program for each package, built from its unchanged source at PyPI. All print the same as in
regular Python.

| Package | Build | Library |
| --- | --- | --- |
| rpds-py | 54 s | 0.4 MB |
| tiktoken | 55 s | 1.8 MB |
| tokenizers 0.23.3 | 143 s | 6.1 MB |
| pydantic-core, used by pydantic 2.14.4 | 166 s | 4.9 MB |

In `transformers`, a BERT tokenizer and a fast tokenizer work, with training, batches, padding and NumPy arrays as the result.

Not solved:

- `safetensors` 0.8.0 does not compile for WASI: its function `read_exact_at` has a body for Unix and for Windows only.
- Threads of Python: `tiktoken`'s `encode_batch` uses a pool and ends with "can't start new thread".
- A panic cannot be caught in Python, where `pyo3` makes it an exception.
