---
id: 10153
title: "Temporary files in Python programs"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: frontend
language_feature: python
goal: ir-full-coverage
depends_on: [10148]
---

# Temporary files

A program in CPython's interpreter can read files and write none. Of the 98 tests of NumPy that fail in js2 (#10140), 93 write
temporary files.

## Implementation Plan

- `/tmp` can be written to, in the memory of the program. Everything else still refuses: a file that is gone with the program
  must not look saved.
- `scripts/cpython-interpreter/files.c` is split by concern: `tree.c` has the files by name, `files.c` WASI's functions for them,
  `system.c` time, random bits and what does not exist, `rust-calls.c` the names for Rust. A file is an object of its own, so it
  stays while it is open, also when it is removed or others are added.
- The entries of a folder are read once, so a program may remove files while it goes through them.
- `dup` and `dup2`, which WASI lacks: NumPy writes and reads arrays through a second number for the file, and pytest catches
  output with them. The program's output is an open file like the others for this.
- Python runs in its UTF-8 mode, its default without a language of the system. Files were ASCII before.

Acceptance criteria:

- [x] `tests/issue-10153-python-temporary-files.test.ts` prints what regular Python prints.
- [x] NumPy's tests that need temporary files pass.
- [x] Quality: one place decides what can be written; no file with two concerns.

## Result

Measured 2026-12-27 with NumPy 2.5.5's own tests inside of js2, in the seven files that had failures: 6 of the 98 are left. Two
map a file into memory (`mmap`), 2 need flags of the processor for overflow, 1 C functions by name in `ctypes`, 1 the texts of
signatures. For pytest's folders, the test run defines `os.getuid`, which Python does not have on WASI.

The interpreter keeps its size (6.6 MB).
