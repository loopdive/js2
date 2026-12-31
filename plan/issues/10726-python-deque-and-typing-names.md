---
id: 10726
title: "Python: deque and the type names of typing"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [9634, 9708, 10716]
---

# Python: deque and the type names of typing

## Problem

Typed programs from before Python 3.10 write `Optional[int]` and `List[int]`, and every search in a graph uses `deque`. The typed frontend refuses both: `the module 'collections' is not supported`.

## Implementation Plan

- **`typing-names.ts`** knows which module offers which name and what Python itself calls it. The parser turns `Optional[X]`, `Union[X, Y]` and `List[X]` into the annotations that `X | None`, `X | Y` and `list[X]` have, with the name that has to be imported (`Annotation.imported`). The module refuses one that is not.
- **`deque-code.ts`** has all that a deque does, as Python without types: a list used as a ring, with the number of elements, the place of the first one, `maxlen` and a count of the changes. The ring grows by as many elements as stand in front of the first one, so appending stays cheap and no slot ever needs a value that stands for nothing.
- **`deques.ts`** has the type, **`deque-methods.ts`** the constructor and the methods, in the shape of `sets.ts` and `set-methods.ts`.
- **Removed**: what sets and deques share is in `collection-type.ts` (the type, the element that a value becomes, the calls of the internal code) and no longer in `sets.ts`; `requireBound` has one path for all annotations in place of eight; the rule for an index is there once; `library-calls.ts` has the two functions that sets, deques and dictionaries each had for calls of their Python code; `collection-values.ts` has what a new or growing set or deque takes its elements from.
- `defaultdict` and `Counter` are dictionaries of another kind and get an issue of their own.

Acceptance: the same output as CPython 3.13 on both backends and with CPython's objects, or a refusal with the line. No new kind of instruction. A deque is not slower than CPython's.

## Result

- `tests/fixtures/python/deques.py`, which `tests/issue-9491-python-frontend.test.ts` runs, `tests/issue-10726-python-deque.test.ts` for the refusals, and 160 random programs with 2,000 operations: the same as CPython 3.13.
- 3 million `append` and `popleft`, 20 loops over a million elements and 1,000 rotations: 0.51 s on WasmGC, 0.62 s on linear memory, 0.79 s in CPython 3.13 (one run each, this container).
- The review found that a program whose only long integer is a literal never made that integer, so `[1, 2][99999999999999999999]` read the first element. The constants of CPython's objects now count as a use of them (`objects/runtime.ts`).
