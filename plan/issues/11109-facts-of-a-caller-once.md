---
id: 11109
title: "Inliner: ask for the facts of a caller once, not for every call in it"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [9936, 10696, 10964]
---

# Inliner: ask for the facts of a caller once, not for every call in it

## Problem

Four Python test files fail on main. Nobody noticed, because CI runs only the root tests that a pull request changes. The move of the Python front end (#10964) changes the imports of all four, so they hold it up.

- `tests/issue-9916-pytorch-training.test.ts`: the program `spiral` takes over ten minutes and runs into its limit of two. The inliner asks for the definitions, the types and the users of values again for every argument of every call. The answers are remembered, but while the compiler checks itself, each question compares the whole function with what it was. So a large function with many calls costs the square of its size.
- `tests/issue-9898-numpy.test.ts`: a number of NumPy is no key of a dict. Since a class with `__eq__` and no `__hash__` has none, as in Python, NumPy's numbers need their own.
- `tests/issue-9550-evaluated-python.test.ts`, `tests/issue-10110-python-hot-code.test.ts`, and a second line of the NumPy test expect error texts of CPython 3.13. The front end follows 3.14 now.

## Implementation Plan

- `classesIn(fn)` in `src/ir/passes/fold-instance-tests.ts` answers the class of any value of one function and reads its facts once. It replaces `knownClassOf` and the three places that handed it these facts for every question. The type of such an answer, `ClassOf`, replaces three spelled-out copies.
- `InstanceVersions` keeps, beside the versions of a callee, which of its parameters are used.
- The library classes with an `__eq__` that are keys in the original get a `__hash__`: the numbers and types of NumPy, and `torch.device`. PyTorch's types lose their `__eq__`, which compared identity as every object does.
- The expected texts become those of CPython 3.14.

Quality: one way to ask for the class of a value, and the middle layer does not grow. Acceptance: the same Wasm bytes, and the four files pass.

## Result

- `tests/issue-9916-pytorch-training.test.ts` takes 43 s, `spiral` 30 s of it instead of 650 s. Without the self-checks, compiling it takes as long as before (about 15 s).
- All four files pass: `tests/issue-9916-pytorch-training.test.ts`, `tests/issue-9898-numpy.test.ts`, `tests/issue-9550-evaluated-python.test.ts`, `tests/issue-10110-python-hot-code.test.ts`.
- The Python fixture programs, Octane and Acorn compile to the same bytes.
- Found in the review and left open: `weakref.ref` is no key either. It has to remember its hash after the object is gone, which the evaluator cannot store on it yet.
- Still red on main and not touched here: `issue-9381`, `issue-9936`, `issue-7354-str-emitter-requests`, and the Python files `issue-10094`, `issue-10242`, `issue-9877`, `issue-9886`.
