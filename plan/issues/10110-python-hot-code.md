---
id: 10110
title: "Python at a prompt: compile hot loops and functions for the objects that are there"
status: in-progress
sprint: current
created: 2026-12-27
updated: 2026-12-27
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
- `tier.ts` measures: it compiles what has taken as long as the compiler would, runs loops in parts of about 50 ms, and gives up
  code that is slower than the interpreter. Code is dropped when a function or class it relies on is not the same any more, and
  compiled again for values of other types.
- `Tier` in `staged/evaluator.ts` is the one interface to the interpreter; `src/compiler/python-session.ts` brings the compiler.

Acceptance criteria:

- [ ] Every session gives the same answers with and without compiled code, also if everything is compiled at once.
- [ ] Ctrl-C stops compiled code. A redefined function is used from the next call on.
- [ ] Programs that are compiled keep their bytes.
- [ ] Quality: no second compiler and no second set of types; one interface to the interpreter.
