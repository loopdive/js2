---
id: 10731
title: "Python: defaultdict, Counter and dict(…)"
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
related: [9657, 10726]
---

# Python: defaultdict, Counter and dict(…)

## Problem

Programs that group or count use `defaultdict(list)` and `Counter(words)`, and copy a dictionary with `dict(d)`. The typed frontend refuses all three.

## Implementation Plan

- **The type** of a dictionary has the name of its class (`DictType.name`). A `defaultdict` or `Counter` is not accepted where `dict[…]` is declared: a missing key would behave in another way than the type tells. `dict(d)` makes a copy.
- **`dictionaries.ts`** keeps the parts that all three share. A `defaultdict` holds them together with what it makes for a missing key.
- **`default-dictionaries.ts`** reads the factory: a class with an empty value, or a lambda for an empty value or a constant. Everything else is refused, since a function as a value has no representation here.
- **`counter-code.ts`** has what a `Counter` does as Python without types, **`counters.ts`** the constructor, methods and operators in the shape of `set-methods.ts`.
- **`collection-classes.ts`** has the calls of the three classes, **`dictionary-entries.ts`** what they and `update` take: a dictionary or pairs.
- **Removed**: the test for a constant expression that `set-methods.ts` had for itself is `constant-expressions.ts`, used by both; `update` has one path for all it takes; what a class makes out of nothing is in `empty-values.ts`, for `default_factory` and `defaultdict`.

Acceptance: the same output as CPython 3.13 on both backends and with CPython's objects, or a refusal with the line. No new kind of instruction. Not slower than CPython.

## Result

- `tests/fixtures/python/counters.py`, which `tests/issue-9491-python-frontend.test.ts` runs, `tests/issue-10731-python-defaultdict-and-counter.test.ts` for the refusals, and 200 random programs: the same as CPython 3.13.
- 2 million counts, 1 million appends into groups and a `Counter` of 500,000 strings: 0.31 to 0.36 s on WasmGC, 0.29 to 0.34 s on linear memory, 0.85 s for the process of CPython 3.13 (this container).
- The review found nine differences. Fixed: a generator in `update` sees what the dictionary has so far; `==` in a tuple or a union compares a `Counter` with a `dict`, and a `set` with a `frozenset` (wrong before this issue too); `elements()` notices later changes; empty arguments. Refused now: the entries of an `Any`, counts that are no integers, a constant factory that could raise.
