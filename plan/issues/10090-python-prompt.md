---
id: 10090
title: "Python at a prompt: type a line, see its result, keep the state"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: frontend
language_feature: python
goal: ir-full-coverage
depends_on: [9550]
---

# A prompt for Python

Every Python program is compiled as a whole today. Trying something out needs a file and a new start for each change.
Asked for on 2026-12-27: type commands, have them interpreted, and later compile what is hot while the session runs.

## Implementation Plan

The evaluation of `staged/` (#9550) already runs Python with classes, closures and generators, at compile time. With
all values known it leaves no residual program, so it can be the interpreter of a session.

- `staged/program.ts`: `evaluation` sets up an evaluation; `residualProgram` and the session both use it.
- `staged/evaluator.ts`: `Live`, the one interface for what differs in a session.
- `src/frontend/python/interactive/`: the session, its heap, when a command is whole, texts of objects.
- `scripts/python-prompt.mts`: the terminal, with the session in a worker for Ctrl-C and a larger stack.
- Text methods: the typed frontend has them in Python (`text-code.ts`). The evaluation runs that code and loses its own
  versions of three of them.

Acceptance criteria:

- [x] A recorded session gives CPython 3.13's answers, errors included.
- [x] What is not supported is refused with a message, never answered wrongly, and the session goes on.
- [x] Programs that are compiled keep their results, and the evaluation its speed.
- [x] Quality: one interface between the evaluation and the session, no second interpreter.

The next step has its own issue: compile hot loops and functions with the types and fields that they have at that moment.

## Result

`tests/issue-10090-python-prompt.test.ts` compares a recorded session with CPython's answers. Of 156 everyday commands tried first,
118 answer what CPython answers and 35 are refused; the other three follow from a refused one or lack a warning.

Speed on Node 22, one machine, 2026-12-27, best of 6, before and after the first version: `fib(20)` 55 and 55 ms, a loop with 100,000 passes
348 and 354 ms, 5,000 appends 280 and 270 ms at compile time. In a session 100,000 appends take under a second, since
lists change in place.

**Review.** One with fresh context compared about 9,100 commands, 79 programs and the terminal with CPython. It found programs that
no longer compiled (a text method used first behind a condition of the run), wrong answers (set order after a removal, any
`RangeError` as a `RecursionError`, missing modules that import, NaN in lists, `dict` of wrong pairs), four crashes that ended the session,
Ctrl-C that comprehensions ignored, and loops over dicts that took quadratic time. These are fixed and tested. What stays is
in the README of the folder.

Not supported yet, the most noticeable: integers beyond 2**53 - 1, operators of sets, `type()` of built-in values and `random` (PR 9805
has both), `json`, `re`, `sys`, bytes, an assignment to a slice, `del` of an item, and the lines of a traceback.

Two results of programs that are compiled changed: an integer literal beyond 2**53 - 1 is refused, it was rounded before; and
operators that Python's own types do not have raise Python's TypeError, they were refused before.
