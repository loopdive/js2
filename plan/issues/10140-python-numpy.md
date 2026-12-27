---
id: 10140
title: "NumPy and other packages in C++ in Python programs"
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
depends_on: [10120]
---

# NumPy and other packages in C++

The step after #10120 towards `transformers`, which imports NumPy first of all.

## Implementation Plan

- `scripts/cpython-interpreter/extension.py` takes the place of `extension.sh`: the tools that a build needs run on this
  computer, so they are installed before the settings of the interpreter apply. It covers Meson and C++.
- `compiler.sh` is the one place with options for clang, for setuptools and Meson alike.
- `src/link/shared-libraries.ts`: a library in C++ imports functions that it defines itself, so that another library could
  replace them. The linker takes the interpreter's, else its own.
- What packages import although a program here cannot use it: `/dev/null`, `ssl`, `mmap`. Using the last two raises.
- `runPython` reports what Python calls a fatal error instead of throwing WebAssembly's.

Acceptance criteria:

- [x] `tests/issue-10120-python-extensions.test.ts` covers packages in C++, their exceptions and `/dev/null`.
- [x] NumPy, unchanged, prints what it prints in regular Python.
- [x] The same command builds packages with setuptools and with Meson.
- [x] An exception in C++ is not silent.
- [x] Quality: no rule for a package; one script with options for the compiler.

## Result

Measured 2026-12-27 with NumPy 2.5.5 and its own tests, run by pytest inside of js2: in 20 test files (arrays' indexing,
universal functions, numbers, texts, dates, masks, linear algebra, FFT, random numbers) more than 35,000 tests passed and 98
did not. Of these, 93 write temporary files; the others need flags of the processor for overflow (2), C functions by name in
`ctypes` (1), texts of signatures, which the interpreter is built without (1), and the captured output of C (1).

`transformers` loads and its GPT-2 configuration works, as do `ujson` and `kiwisolver` (up to its first exception in C++).

Open, each its own issue: Rust, for `tokenizers` and `safetensors`; exceptions in C++; writing files in memory; the 5 seconds
that `transformers` takes to load, and its size of 116 MB.
