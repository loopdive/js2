---
id: 10156
title: "Python programs start faster: bytecode of the packages that they load themselves"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: frontend
language_feature: python
goal: ir-full-coverage
depends_on: [10153]
---

# Bytecode in the program

The compiler loads packages and stores the memory (#10103), up to the first import that asks for the time or for random bits.
From there the program loads them when it starts. `transformers` does so because it makes a session number (`uuid4`) when it
is loaded, and Python then translates each of its files to bytecode, at every start.

## Implementation Plan

- `src/compiler/python-interpreter/program.ts`: once the memory is stored, the interpreter goes on with all imports of the program
  and its own files, and Python writes the bytecode as it always does. The files go into the stored module; what ran for them
  does not.
- Python writes to `/bytecode` (`pycache_prefix`), the second folder that `files.c` allows. The program itself writes none.
- `instance.ts` reads the files through `js2_file_at`.

Acceptance criteria:

- [x] `tests/issue-10156-python-bytecode.test.ts`: only what the program has to load is there, and two builds have the same bytes.
- [x] `transformers` starts at least twice as fast.
- [x] Quality: no rule for a package; Python's own cache, with its own checks.

## Result

Measured 2026-12-27 in a cloud container with 4 cores and other work beside it, start and run of one program:

| Program | Before | After |
| --- | --- | --- |
| GPT-2 configuration of `transformers` | 6.9 s | 2.8 s |
| Fast tokenizer, trained | 7.7 s | 2.6 s |

Regular Python needs 1.0 s for the first one with its cache and 2.8 s without. The module grows from 122 to 131 MB. 29 programs with
other packages print the same as before and in regular Python; their size grows by less than 1 % (three measured).

An import that waits for time to pass never ends while the compiler runs it, as before for a program's first imports. This now holds
for its other imports too.
