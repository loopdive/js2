---
id: 10858
title: "Python AOT: support enumerate subclasses and reversible iterator state"
status: done
completed: 2027-01-01
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: frontend
language_feature: python
goal: npm-library-support
related: [10821, 10833, 10848]
---

## Problem

The guest passes all 92 CPython 3.14.6 test_enumerate cases. Direct
compilation stops at class MyEnum(enumerate) before discovery. Iterator
state must survive pickling even after consuming part of the source.

## Implementation Plan

Use the evaluator's existing classes and heap-backed iterator cursors.
Share the constructor and reduction code between the built-in and subclasses.
Use CPython Objects/enumobject.c and the embedded guest to check index
conversion, tuple ownership, reverse sequence access and exhaustion.
Verify the unmodified suite and its passing test IDs on both direct backends.

## Results

The direct Linear and WasmGC runs each pass all 22 test_iterlen cases
and 78 of 92 test_enumerate cases. The default result for test_enumerate
is incomplete because 14 cases require the CPython implementation name.
A separate --include-cpython-only run enables those methods at import
and matches all 92 guest IDs on each backend. It leaves the normal
result, implementation name and reference comparison unchanged.

tests/issue-10858-python-enumerate.test.ts checks guest outputs for all
six pickle protocols, borrowed and escaping tuples, live reverse reads,
reference counts and a cycle. The staged collector models visible roots
and explicit collection. Automatic collection, generations and object
finalization remain open. No full test_iter or full-suite claim.
