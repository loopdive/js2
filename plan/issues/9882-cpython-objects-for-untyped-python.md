---
id: 9882
title: "Python values without a known type are CPython's own objects"
status: done
created: 2026-12-26
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: l
feasibility: hard
reasoning_effort: high
task_type: feature
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [9491, 9550]
import-cycles-allow:
  - frontend->ir: 59 # 2026-12-27 (#9882): four new files of the Python frontend use the IR's vocabulary, as the others do; nothing in src/ir imports a frontend
---

# Python values without a known type are CPython's own objects

## Problem

The Python frontend refuses a parameter without a type, a list of mixed values, a dictionary, a tuple and most methods.
The project lead wants CPython's representation of dynamic objects where types cannot be proven, with as much of
CPython's C source as possible, while proven types stay as fast as they are.

## Implementation Plan

Design and its reasons: [ADR-0025](../../docs/adr/0025-cpython-objects-for-untyped-python.md).

1. **The library.** `scripts/cpython-objects/build.sh` compiles CPython 3.14.6 without its interpreter to
   `third_party/cpython/objects.wasm`, which keeps its relocations.
2. **Join.** `src/link/library.ts` finds what the roots reach, on top of the reader of `src/link/`;
   `src/compiler/joined-library.ts` puts that into a finished module. The program calls stubs, whose places the
   functions of the library take: the way of the C frontend's host functions.
3. **Frontend.** One more value type, `object`, in `src/frontend/python/objects/`. The operations of known types stay where they
   are and come first. Where one of them would refuse, the values become objects.

**Reuse.** The object file reader, `copyBody`, `addSignature` and the memory image of the linear backend; the prelude for texts
and errors on their way across.

**Quality.** Everything about objects is in one folder. The files of the typed translation ask it in one place per
operation. The ranges of `+`, `-` and `*` move into one table that the check for overflow and the choice of objects share.

**Acceptance.** Untyped programs print what CPython 3.14 prints and end with its errors; memory does not grow with the number of passes; programs with
types keep their bytes, with and without the library; a program holds only what it uses.

## Result

- Supported and not supported: `src/frontend/python/README.md`, "Values without a known type".
- Smallest untyped program: 684 KB, 182 KB with Brotli. With types it is 21 KB, as before.
- Speed: 1.3 to 3 times the time of CPython. Tables in the ADR.
- Same bytes as main for all 84 modules that the tests of #9491 and #9504 compile, on both backends.
- Two independent reviews compared 474 small programs with CPython 3.14. Fixed: the text of large floats, assignments to
  several targets, halves of surrogate pairs, unpacking into more than 64 targets, conversions that changed the type. No
  leak was found. What still differs is in the README's list.
- A third review compared 1,360 programs. Fixed: a `return` released the variables that its `finally` still uses; two loops
  at one place of an f-string shared their iterator; a loop over a number crashed the compiler; `int()` of a long text;
  elements and in-place changes of typed containers, and an object given to an `Any`, were refused.
- 2026-12-27, merged with the typed tuples, dictionaries, sets, unions, exceptions, generators and library modules of
  main: these stay in front, and `objects/fallback.ts` is the only place that decides for objects. 250 programs of the
  Python tests keep their bytes with the library. 76 that main refuses compile now and give CPython's output and errors.
  Comprehensions, `try` around CPython's errors and bit operators work with objects. A caught exception no longer stays
  in the memory. A program of 100 untyped functions is translated twice instead of over 400 times, in 2.5 s.
- Next: types found from the calls of a function, objects in fields (the question of two heaps), objects as arguments of
  the library's functions, the linear backend, NumPy's part of the C API.
