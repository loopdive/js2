---
id: 9607
title: "Python: try, except, else and finally"
status: in-progress
created: 2026-12-26
updated: 2026-12-26
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [9491, 9504, 9550]
---

# Python: try, except, else and finally

## Problem

The project lead wants Python's standard library compiled from its own source files. 132 of the 159 public modules of
CPython 3.13 that are written in Python use `try` (counted 2026-12-25). The frontend refuses it: every exception ends the
program.

## Implementation Plan

- **IR:** nothing new. `try` and `throw` of the core already have a handler with a payload, and a `finally` that runs on
  every way out, also with `return`, `break` and `continue` (`lowering/abrupt-exits.ts`).
- **Values:** an exception is an instance of a class in the prelude (`prelude.ts`), so its text, `is` and storage in
  variables work like those of any instance. `exceptions.ts` has the tree of the built-in exceptions;
  `exception-values.ts` makes, throws and reports them; `raising.ts` is `raise`, `handlers.ts` is `try`. This moves what
  `lower-statement.ts` had about raising out of it.
- **Reports:** a program without `try` keeps its bytes: it writes the report where it raises. With `try`, the start and
  the functions that the host calls write it for what leaves them.
- **Names:** what the code of a `try` binds may be unbound in its handlers and after them; the flow analysis of `body.ts`
  covers that with the sets it already has.

Acceptance: programs with `try` print what CPython prints on both backends or are refused with the line; programs
without it compile to the same bytes; no file grows beyond its concern.

## Result

- 47 small programs on both backends against CPython: 30 behave the same, 15 are refused, and 2 differ on purpose. They
  handle the `OverflowError` of an integer beyond 2^53 − 1, which Python does not have; no handler takes it.
- The three fixtures without `try` compile to the same bytes as before on both backends.
- `lower-statement.ts` has 50 lines less.

## Not in this issue

- `try` in programs without types (`staged/`) and in files that TypeScript imports, where errors of TypeScript have to be
  handled too.
- Exceptions of the program's own: they need inheritance.
- `args`, `repr` and the traceback.

## Review

Part of the review of [#9621](9621-python-library-from-its-source.md), whose findings are fixed.
