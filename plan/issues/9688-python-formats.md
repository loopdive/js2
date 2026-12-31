---
id: 9688
title: "Python: values in a format, and round"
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
related: [9491, 9550, 9678]
---

# Python: values in a format, and round

## Problem

`f"{x:.2f}"`, `"%d" % n` and `round(x, 2)` are refused, in typed programs and for values that only the run of an evaluated program (#9550) knows, such as the loss of a model.

## Implementation Plan

- **`format(value, spec)` is Python code** without types (`format-code.ts`), like the methods of `str`. It reads the format while the program runs, since `f"{x:{width}}"` makes one there.
- **A number is written from the digits of its exact value**, a list of limbs, and rounded once, to the even digit. `f`, `e`, `g`, `%` and `round` share this.
- **f-strings, `str.format` and `%`** become calls of that function in `formats.ts`. `str.format` uses the parser of f-strings. What stands between `%` and its letter is read in one place
  (`percent.ts`) for typed and evaluated programs.
- **Evaluated programs** leave the format of a value that only the run knows to the program that remains.

Quality: one implementation of `%` templates instead of two; no format is written in TypeScript for the run.

Acceptance: random programs print what CPython 3.13 prints on both backends or are refused with the line.

## Result

- 126 random programs with 22 formats each print the same as CPython 3.13 on both backends, except that a `round` or `%d` whose result is beyond 2**53 - 1 ends the program, which is a
  documented limit. None is refused.
- Speed (2026-12-26, in a container, one run): 200,000 texts with three formats each take 0.41 s on WasmGC and 0.63 s on linear memory against 0.10 s in CPython, whose code is C.
- With it came `f"{x=}"`, `bin`, `oct` and `hex`.

## Simplified

- The evaluator's own reading of `%` templates moved to `percent.ts`, which typed programs use too.

## Review (2026-12-26)

Found by the review described in [#9678](9678-python-texts.md) and fixed:

- `{}` beside `{0}`, a format inside of the format of a format, and `%` with a value that can be a tuple were accepted. They are refused.
- None with a format that is empty when the program runs raised an exception.
- The messages for characters outside of ASCII, `__`, `%c`, and sizes with too many digits are CPython's now.
- The function that reads a format is three functions, and the nested choice of what `%` makes of a value is a table.

## Not in this issue

- Fields with attributes or indexes, `%(name)s`, `__format__` of classes, `string.Template`.
