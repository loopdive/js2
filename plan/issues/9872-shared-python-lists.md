---
id: 9872
title: "Lists of numbers cross the border between TypeScript and Python without a copy where nobody can tell"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: frontend
language_feature: arrays
es_edition: multi
goal: performance
related: [9115, 9504, 9518, 9520, 9829, 9848]
depends_on: [9848]
# 2026-12-26: a frontend builds IR as before; one field of the preparation, its comment and its value, for the code that joins a program.
import-cycles-allow:
  - frontend->ir: 55 # 2026-12-26 (#9872): +4 on 51; a frontend builds IR, and nothing in src/ir imports src/frontend/python
loc-budget-allow:
  - src/ir/prepared-program/program-source.ts
---

# #9872 — Lists of numbers cross the border without a copy

A list that goes from TypeScript to Python or back is copied, so that a change on one side does not reach the other
(#9504). In the demo (#9518) the copies are 85 % of the time (profile of 2026-12-26, `measure`, 1,000 readings). Both
sides can hold the numbers in the same way: a Python `list[float]` or `list[int]` is a vector of f64, and so is the inside
of a proven array of numbers (#9115, #9848).

## Implementation Plan

- **The proof lets the array through.** `Array.isArray(a)`, which the module for the Python file asks, is one more use
  that a proven array answers (`askedForArray`). An array that never gets an element takes the kind of the arrays it meets,
  so that one call with `[]` does not turn all the others into hash tables.
- **What Python does with a list** its text says (`imported/ownership.ts`). A parameter is *borrowed* if the function
  only reads it: `len`, an index, `for`, a condition, text, or a parameter that borrows. A result is *given away* if it is a
  new list to which the function leaves no other reference. Anything else counts as kept. The answers start as yes and
  are taken back until none changes, for functions that call each other.
- **Into Python** (`$lend_list$`): the vector itself if the parameter is borrowed. Only if no code of the program can run
  meanwhile and change the array: Python calls no TypeScript, and only numbers and booleans follow the list, because a
  getter of a later argument is such code, too. Otherwise (`$in_list$`) a copy of the vector as a whole. Both look at each
  number first: a NaN can be a hole, and an `int` has to be a whole number, not −0. Whatever does not fit takes the old
  way, one element after the other, with its `TypeError`.
- **Out of Python** (`$give_list$`, `$out_list$`): an array around the list's vector, or around a copy.
- **Only for the arrays of numbers that the program really has in that form.** At run time the entry tests the class of
  what it gets. The form is the one that the lowering chose (`SealedProgram.numberArrays`), so `join.ts` needs no analysis.
- The bits that mark a hole must not come from Python: every float that goes in is made quiet (`fromJavaScript`).

Quality: the entries stay a list of small functions (`entries.ts`); what they do with a vector is in `shared-lists.ts`, and
the struct of a proven array is known only to `src/ir/classes/number-arrays.ts`.

Not included: lists of strings, lists and instances; programs without a class or constructor of their own, whose arrays
are not proven ones (#8948); methods of Python classes that hand a list on to another method, which count as keeping it.

## Acceptance criteria

- A change on one side never reaches the other, on both backends, also through module variables, fields and results.
- The demo's `measure` spends most of its time in the Python code.

## Test Results

µs per round, best of 25 runs of 300 rounds, Node 22, one container, 2026-12-26:

| | before (#9848) | after |
| --- | --- | --- |
| standalone | 47.2 | 9.0 |
| linear | 54.0 | 9.0 |

`tests/issue-9872-shared-python-lists.test.ts`: 25 functions with what they do to their lists, 24 lines of a program that
changes lists on both sides, one where Python calls TypeScript that changes the list, and 10 programs of arrays. 15 random programs with 90 scenarios (`random-array-program.ts`, now with
`Array.isArray`) answer as Node does. With an
`ownership.ts` that always says yes, that test fails.

## Review

A review with fresh context compared this with the version that copies: 73 Python functions and 24 random programs of two
Python files on both backends, 131 programs of arrays. What Python does with a list was right each time. It found three
wrong answers, repaired here with a test each:

- A list was lent before the later arguments were looked at, and a getter or a proxy among them could change it. Now only
  numbers and booleans may follow a lent list.
- A list of more than 2^23 elements became an array whose `length` could not be reduced. Such a list is copied into an
  ordinary one.
- `(n++, Array.isArray)(a)` left out `n++`. The callee has to be `Array.isArray` itself (`isSpelled`). `Array.from` and
  `new Array` had the same fault (#9848).

Its points on structure are worked in, except that `isOnly` stays one walk over all parts of the code: a kind of
statement that it does not know counts as keeping the list.

The demo page is rebuilt with it (`scripts/python-import/build.mts`, 2026-12-26). The µs per warm round on it: 9.0 on both
backends, 14.4 for TypeScript alone, 5.6 for JavaScript in V8, 119 for CPython 3.14.6 and 254 for Pyodide.

## Repairs after a merge, 2026-12-27

Main now has generators, iterators as values, assignments to several targets and functions of imported modules. Each of them
could keep or change a list that crossed the border without a copy, so `ownership.ts` names the functions of the language that
are done with a list when they return, allows the lazy ones only where a loop or such a function uses them up, and counts a
list as kept where a generator, a lambda or an inner function reads it.
