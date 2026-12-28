---
id: 10352
title: "Python AOT: compile CPython's abc module and enforce abstract methods"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: feature
area: frontend
language_feature: python
goal: npm-library-support
related: [10242, 10326]
depends_on: [10326]
loc-budget-allow:
  # 2026-12-28. Two unmodified CPython sources (340 lines) and six generated table lines.
  - src/stdlib/generated/python-library.ts
---

## Problem

Importing the upstream abc module stops when abstractclassmethod extends
classmethod. The same import is on the path from unittest. Abstract classes
also need the metaclass to compute their missing implementations before a
constructor can run.

## Implementation Plan

- Compile unmodified CPython library files through the staged frontend.
  Keep the caller's module search path ahead of the bundled originals.
- Bind inherited descriptors, run class creation hooks and enforce the
  computed abstract method set when constructing instances.
- Compare concrete and incomplete classes against CPython on WasmGC, linear
  Wasm and native. Check the original library tree separately from the bundle.

## Result

The staged evaluator now runs the original abc and _py_abc modules. The
Python implementation computes the missing methods and owns the registries
and their invalidation. The evaluator binds descriptor subclasses and calls
the selected metaclass with the class namespace. It checks abstract methods
at object allocation. Class options pass through type.__new__ to the inherited
__init_subclass__ hook. An exit handler can suppress or propagate an exception
raised during evaluation, including a failed abstract allocation.

The bundle uses CPython 3.13.18. Supplying the 3.14.6 Lib tree selects its
files instead. The direct path supports class keys in _weakrefset for the
duration of an evaluation. It has no weak-reference collection. int and str
subclasses can participate in registration and subclass checks. Constructing
their instances still requires a representation for the scalar payload.
Nonempty slots, custom metaclass __call__ and traceback inspection remain
unsupported.

## Verification

`tests/issue-10352-python-abc.test.ts` compares the output of
`tests/fixtures/python/stdlib-abc.py` with CPython 3.14 on both Wasm backends
and native. It covers descriptors, changes after class creation, cycles,
transitive registration, cache invalidation and class keywords. It also
checks module precedence, refusals and nested context managers.

Separately, the embedded CPython 3.14.6 interpreter ran all 72 cases of
test.test_abc on each of Wasm and native with zero failures, errors or skips.
The direct compiler still needs the full unittest imports to run that suite
through its original runner.
