---
id: 9491
title: "Python frontend as a proof of concept: a second source language on the shared IR"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [3954, 4551, 8837]
import-cycles-allow:
  - frontend->ir: 35 # 2026-12-25 (#9491): a frontend builds IR; nothing in src/ir imports src/frontend/python, so no cycle of files grows
---

# Python on the shared IR

## Problem

The IR is described as a neutral core with a JavaScript dialect (`src/ir/dialect/README.md`, #3954), but only
JavaScript uses it. Whether the core means the same to another language was never tried. The project lead asked for a
proof of concept that adds Python and shares every part of the IR that fits both languages.

## Implementation Plan

**Where it joins.** `TypedIrProgramInput` (`src/ir/program/input-contracts.ts`) is the first point behind which nothing
loads TypeScript. A Python frontend produces it; optimizer, runtime, both backends and emitter stay as they are.

**Structure.**

- `src/frontend/python/`: one module for each of tokens, expressions, statements, numbers, containers, built-ins and the
  whole program. Python's semantics are core instructions, and support functions written in Python (`prelude.ts`).
- `src/compiler/python-program.ts`: compile and run.
- No new instruction kind, no change of an existing one, no move inside `src/ir/`.

**Reused, and duplicates removed.**

- `src/compiler/prepared-emission.ts`: the half of `ir-program-driver.ts` behind the preparation, now used by both.
- The makers of source, unit and class ids move from `src/ir/identity.ts`, which loads TypeScript, to the other id makers
  in `src/shared/contracts/identity-values.ts`.

**Acceptance.**

1. Output equal to CPython 3.13 on both backends for the fixtures and for random numbers.
2. What is not supported is refused with its line, not compiled to something else.
3. The programs use no instruction of `src/ir/core/dialect/js.ts`; the frontend loads no TypeScript.
4. JavaScript output stays byte-identical.
5. Code quality: one concern per module, tables instead of repeated branches, no function near the size budget.

## Result (2026-12-25, main ffd70659)

- Fixtures (`tests/issue-9491-python-frontend.test.ts`) and three random programs (13,097 lines of integer, float and
  mixed operations and number texts, CPython 3.13.18 as the oracle) print the same on both backends.
- Median run time in ms, Node 22, the same machine, the last of three runs of the whole comparison (Collatz and the
  matrix product varied by up to 1.6 times between runs). CPython is the median of 3 calls, the others of 9. "JS" is a
  hand-written equivalent in V8, not compiled by js2.

| Program | CPython | WasmGC | Linear | JS |
| --- | ---: | ---: | ---: | ---: |
| `fib(27)` | 16.4 | 1.3 | 1.4 | 1.7 |
| sieve to 1,000,000 | 65.5 | 24.8 | 23.9 | 11.3 |
| Mandelbrot 200 × 200 | 72.7 | 2.6 | 3.0 | 2.9 |
| Collatz below 30,000 | 148.3 | 17.7 | 17.7 | 7.2 |
| matrix product 110 × 110 | 75.2 | 6.4 | 6.4 | 1.7 |

  The module with all five is 5,756 bytes (WasmGC) and 9,791 bytes (linear).

- JavaScript output: all 805 programs of `scripts/prepared-byte-identity.mts` have the same outcome as on main 131bea67.
- A review with fresh context found three silent differences (one-line blocks over several lines, `*=` on a list, a
  function that replaces an imported name) and smaller faults. All are fixed or refused and have a test, except two that
  the README lists: very long `elif` chains, and module variables the host reads before they have a value. Its 400
  random control-flow programs showed no difference to CPython.

## What the trial says about the core

The core carried all of the subset. Four places where it is less neutral, or less finished, than its description:

1. **Records and nested vectors have no Prepared backend.** `object.new` with a shape and a vector of vectors are core
   instructions, but the Prepared resolver refuses both. Python classes and `list[list[int]]` need them first.
2. **Reading one character** exists as `string.char_at`, which the Prepared path does not back. The frontend calls the
   runtime function `js.object.string-substring` instead: neutral in what it does, not in its name.
3. **A reference in a variable** has to be stored as `externref` and cast back (`coerce.from_externref`, which was made
   for coroutine frames). A slot or a module global of type string or vector would remove the cast.
4. **Number text and output** are called `async.number.to-string` and `async.console.log-string`.

The next step for Python would be 1, which also serves the sealed classes of JavaScript.
