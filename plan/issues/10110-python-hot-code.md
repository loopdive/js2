---
id: 10110
title: "Python at a prompt: compile hot loops and functions for the objects that are there"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: m
feasibility: hard
reasoning_effort: high
task_type: feature
area: frontend
language_feature: python
goal: ir-full-coverage
depends_on: [10090]
---

# Compile what is hot in a Python session

The prompt (#10090) interprets every command. Asked for on 2026-12-27, for this mode only: objects start with a layout that
fits the fields they have now, and code that gets hot is compiled while the session runs, again when things change.

## Implementation Plan

Measured first, 2026-12-27, Node 22, head 4073dd989: the typed frontend compiles a small loop in 15 to 45 ms once the compiler
is warm; 10 million passes then take 67 ms. The interpreter needs about 3.5 us for one pass.

A piece of hot code becomes a typed Python program of its own (`src/frontend/python/interactive/compiled/`):

- `shapes.ts` reads the types of variables, elements and fields from the values. `dependencies.ts` collects the functions and
  classes that the code gets to. `annotating/` (#10063) finds the types in between, and the typed frontend checks all of them.
- `entries.ts` makes the entry: some passes of a loop, or a call. `unit-code.ts` puts the program together.
- `crossing-code.ts` and `crossing.ts` copy values in and changes back, through functions of numbers written in Python.
- **Nothing changes before a run has succeeded.** After an exception, an integer that is too large or Ctrl-C the result is
  dropped, and the interpreter does the same part again. So all messages and all limits stay the interpreter's.
- `site.ts` and `passes.ts` measure: it compiles what has taken as long as the compiler would, runs loops in parts of about 50 ms, and gives up
  code that is slower than the interpreter. Code is dropped when a function or class it relies on is not the same any more, and
  compiled again for values of other types.
- `Tier` in `staged/evaluator.ts` is the one interface to the interpreter; `src/compiler/python-session.ts` brings the compiler.

Acceptance criteria:

- [x] Every session gives the same answers with and without compiled code, also if everything is compiled at once, but for the
      differences that the README names.
- [x] Ctrl-C stops compiled code. A redefined function is used from the next call on.
- [x] Programs that are compiled keep their bytes.
- [x] Quality: no second compiler and no second set of types; one interface to the interpreter.

## Result

Measured on 2026-12-27, Node 22, 4 shared cores, a cold compiler, interpreter against compiled, one run each beside other tests:

| Program | Interpreter | Compiled |
| --- | --- | --- |
| a loop of 3 million passes | 12.3 s | 0.6 s |
| `fib(27)` | 3.7 s | 0.25 s |
| primes up to 100,000 | 16.5 s | 0.2 s |
| 100 objects, 3,000 steps | 5.5 s | 1.8 s |
| eight steps of Life on 64 x 64 | 3.3 s | 1.2 s |
| counting 32,400 words in a dict | 0.5 s | 2.4 s |

The last row is slower: the compiler needs a second for its first program with a dict. The prompt therefore compiles a small
program while the first command is typed.

- 355 random programs with CPython 3.13's answers, everything compiled: no wrong answer. 13 of them end with a refusal.
- 53 builds of the fixtures, with and without CPython's objects, have the same bytes as before.
- A review with fresh eyes ran 115 sessions and found 14 faults, among them: the distance of a `range` was part of the code, a
  method could change a variable unnoticed, a class defined again was not noticed. All that gave a wrong value are fixed; the rest is
  in the README ("Hot code of a session").
