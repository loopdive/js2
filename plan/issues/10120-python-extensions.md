---
id: 10120
title: "Parts of Python packages in C become a part of the program"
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
depends_on: [10103]
---

# Parts of packages in C

Part of Thomas's question of 2026-12-27 whether packages like `transformers` can run in js2. In the interpreter (#10103) it
stops at `regex`, whose matching is written in C, and then at NumPy. The mechanism comes first, for all such packages.

## Implementation Plan

- `scripts/cpython-interpreter/extension.sh` builds a package from its source at PyPI with the package's own build. The
  result is a standard shared library of WebAssembly; what it lacks is imported. `build.sh` exports Python's functions and
  the C library for it.
- `src/link/shared-libraries.ts` loads libraries into a running module, and joins their code with it later. It reuses
  `parseObject`, `layoutModules` and `emitLinked`. What a library imports as a number (its addresses) becomes a constant of
  a small module; its data is in the stored memory.
- `src/link/stored-memory.ts` leaves out the exports that only libraries need.
- `src/compiler/python-interpreter/`: `packages.ts` finds the libraries by CPython's name for them, `instance.ts` makes them
  known as modules before Python starts.

Acceptance criteria:

- [x] `regex` prints what it prints in regular Python, unchanged and without a rule for it.
- [x] The report still names what is not in the program.
- [x] A function that the interpreter lacks is named when the program is compiled.
- [x] Quality: one emitter and one instruction decoder for all linking; nothing named after a package.

## Result

Eight packages, built from PyPI with one command each, print the same as regular Python: `regex`, `msgpack`, `markupsafe`,
`simplejson`, `multidict`, `wrapt`, `xxhash`, `lz4`. `regex` adds 0.7 MB to a program.

Found on the way:

- Packages declare C functions without the parameters that Python calls them with. WebAssembly stops there. CPython has a
  check for it, for Emscripten only and with a compiler builtin that clang 21 lacks; `calls.s` is that function. Calls are
  not measurably slower: methods, dictionaries, properties and `fib` in the interpreter, two runs each.
- A library's start function clears its data. In the finished program that would undo what the library did when it was
  loaded, so the program does not run it.

Open, each its own issue: C++; modules of Python that the interpreter lacks, such as `mmap`, which `bitarray` needs;
NumPy.
