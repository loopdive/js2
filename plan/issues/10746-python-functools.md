---
id: 10746
title: "Python: functools"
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
related: [9721, 9657, 10731]
---

# Python: functools

## Problem

`@cache` in front of a recursive function is how Python programs avoid repeated work, and `reduce`, `partial` and `cmp_to_key` are the other common parts of `functools`. The typed frontend refuses the module.

## Implementation Plan

- **`cached-functions.ts`** replaces a decorated function before any type is known, as `dataclasses.ts` does with a class: the function under another name, a dictionary for the results, and a function that looks there first. What that one does is Python code on top of the dictionaries (`CACHES` in `functools-code.ts`). The order of the dictionary is the order of use, so no second structure is needed; a dictionary now remembers before which place no entry is left, so the oldest one is found without a search from the start.
- **`partials.ts`**: a partial function is a `LambdaType` that holds the early arguments. Its code depends on the arguments of a call, so each form of call gets one.
- **`cmp_to_key`** has no value of its own: `sorted` and `sort` take the function itself, and the one merge sort in `iterables.ts` asks it.
- **`reduce`** is Python code.
- **On the way**: a lambda or a function can return a call that returns None. A key can be None, since the hash for that existed for the fields of classes.
- **Removed**: the second definition of what of an optional value has a hash (`OptionalType.hasHash`); `lowerCall` is the one place that knows the classes `set` and `dict`.

Acceptance: the same output as CPython 3.13 on both backends and with CPython's objects, or a refusal with the line. No new kind of instruction. Sorting and dictionaries are not slower than before.

## Result

- `tests/fixtures/python/functools-functions.py`, which `tests/issue-9491-python-frontend.test.ts` runs, `tests/issue-10746-python-functools.test.ts` for the refusals, and 120 random programs with it and 60 with None in sets, dictionaries, deques and counters: the same as CPython 3.13.
- Sorting 2.4 million numbers and 3 million changes of a dictionary, four runs each: 0.73 to 0.88 s on WasmGC (main: 0.76 to 1.01 s), 0.73 to 0.86 s on linear memory (main: 0.69 to 1.01 s).
- A program with a recursive `@cache`, 1.5 million calls through an `lru_cache` of 1,000, a sort with `cmp_to_key` and 3 million calls of a partial function: 0.84 to 1.05 s on WasmGC, 1.02 to 1.20 s on linear memory, 1.09 s for the process of CPython 3.13, whose `functools` is in C.
- `d.keys() == {1}` was `False` for every set before; it is refused now.
- The review of about 190 programs found one wrong result (a partial function whose keyword has the name of the function it calls) and refusals of a `*args` of two lengths, of a cached parameter with a name of the made code and of `None in d`; all are fixed.
- A chain of functions that each return a call of the next one is translated in the same time as before; the first version doubled it at each level (`tests/issue-9721-python-lambdas.test.ts` found it).
