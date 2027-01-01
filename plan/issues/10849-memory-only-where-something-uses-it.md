---
id: 10849
title: "A Rust or C library that uses no memory gets none again"
status: done
completed: 2027-01-01
created: 2027-01-01
updated: 2027-01-01
assignee: ttraenkler/claude-slim-down
sprint: current
priority: high
horizon: s
feasibility: easy
reasoning_effort: max
task_type: bugfix
area: compiler
goal: maintainability
related: [9561, 9535, 10623, 10820]
---

## Problem

`tests/issue-9561-rust-frontend.test.ts`, case "compiles a library that needs
no memory", is red on main: the module exports `memory` beside `_start`, and
that memory has 128 pages (8 MiB) which nothing reads or writes.

A test that is red on main stops every PR that changes its file, because the
pre-push hook and the merge queue run each changed root test file. The package
frame (#10820) changes the import lines of that file
and cannot be pushed until the case is green.

## Measured before planning

Head `ff657ff22f` (main, 2027-01-01).

- `git bisect --first-parent` between `568d93383c` (2026-12-26, the Rust front
  end lands, the case passes) and `c8fd64c1f8`, 10 steps with a probe that
  compiles the library of the test: the first bad commit is `d0de2ea546`, the
  merge of PR 10371 (#10623, 2026-12-31 08:12Z).
- That PR changed one rule in `compileSourceProgram`
  (`src/compiler/source-program.ts`). Before: the memory that the emitted module
  has gets the size that the caller names. After: a module without a memory
  gets one of that size as well, "Relocated code can be the sole memory user".
- The rule is right for its one user, a Python program whose kernels are
  compiled C that is joined to the module afterwards
  (`moduleWithKernels` in `src/compiler/python-program.ts`, which names a size
  only when there is such code). It is wrong for C and Rust: their size is the
  stack and the data (`StaticData.size`, `MemoryImage.size`, never below the
  stack's 8 MiB), and their own code shows whether it uses the memory.
- So one number had two meanings: "the size of the memory, if there is one" and
  "there is a memory".

## Implementation Plan

Target structure: the caller says which of the two it means. The rule stays in
`compileSourceProgram`, the one place between emission and lowering, where the
size must be known ("reserved before linear objects get their addresses").

- `src/compiler/source-program.ts`: the fourth parameter becomes
  `memory?: OwnMemory` with `size` and `forJoinedCode`. A memory is created only
  for `forJoinedCode`. The `min > 0` test goes: it told the Python caller with
  kernels from the one that passes 0.
- Callers: `c-program.ts` and `rust-program.ts` pass `{ size }`,
  `python-program.ts` passes `{ size: 0 }` for CPython's objects and
  `{ size, forJoinedCode: true }` for compiled kernels.
- Reuse: nothing new besides the interface. No second rule elsewhere:
  `withMemoryAndHosts` (`kernel-image.ts`) keeps its own, which is about data
  segments after the lowering.

Acceptance criteria:

1. The red case of `tests/issue-9561-rust-frontend.test.ts` passes.
2. Python programs compile to the same bytes as before, on both backends.
3. C programs compile to the same bytes as before.
4. Both halves of the rule are held by a test on both backends.
5. Code quality: no flag without a user, no branch for a case that cannot
   occur, the two drivers keep their length.

## Result

Head `ff657ff22f` plus this branch, 2027-01-01.

- `tests/issue-9561-rust-frontend.test.ts`: 7 passed, 3 skipped (they need the
  Rust toolchain), 0 failed. Before: 6 passed, 1 failed.
- New `tests/issue-10849-own-memory.test.ts`, 5 cases on both backends: no
  memory where nothing uses it, a memory for joined code, and the objects of
  the linear backend behind the joined code's part. With main's rule put back,
  2 of the 5 fail.
- Bytes of 48 programs, compiled with main's four files and with this branch's
  (`.tmp/bytes.mts`, not committed): 47 are equal. They are the 7 C fixtures of
  `tests/fixtures/c/` and `int main(void) { return 3; }`, the Rust program of
  the test, 19 Python programs on both backends (12 of `numpy.txt`, 3 of
  `numpy-random.txt`, two with PyTorch, one without a library, `print(1 + 2)`
  through `compilePython`). The one that differs is the Rust library without
  memory: 154 bytes with a memory of 128 pages before, 139 bytes without one now.
- Tests: the four C files, `issue-9491-python-frontend`,
  `issue-9905-pytorch-kernels`, `issue-9939-numpy-matrix-product`,
  `issue-10623-python-memory-views` and six more files with C kernels pass.
  `issue-9550-evaluated-python` (`os.chdir('/')`) and `issue-9898-numpy`
  (`np.int64(1)` as a key) each have one red case, which is red in the same way
  with main's four files.
- Why Python is unchanged: a size reaches the rule with `forJoinedCode` exactly
  where it reached main's rule with more than 0 pages. `StaticData` starts at
  the stack's 8 MiB, so a program with compiled kernels never names less.

What was simplified: one number with two meanings is an option that says which
one is meant, and the `min > 0` test that told the callers apart is gone. The
two drivers `c-program.ts` and `rust-program.ts` keep their length. Their one
shared line stays in both: a helper for it would add more lines than it removes.

## Left for later

- No vitest case needs the memory for joined code: with that half of the rule
  taken out, the 19 Python programs above compile to the same bytes and 65
  tests in six files with C kernels pass. Whatever needed it in PR 10371 is not
  in the root tests. The new test file holds the rule itself.
- `issue-9550-evaluated-python` and `issue-9898-numpy` are red on main in one
  case each (Python lane).
