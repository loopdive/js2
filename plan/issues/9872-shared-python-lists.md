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
# 2026-12-26: one field of the preparation, its comment and its value, for the code that joins a program.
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
- **Into Python** (`$lend_list$`): the vector itself if the parameter is borrowed. Only if Python calls no TypeScript,
  which could change the array meanwhile. Otherwise (`$in_list$`) a copy of the vector as a whole. Both look at each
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
