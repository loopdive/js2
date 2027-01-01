---
id: 10919
title: "Python AOT: support iterable set operations and updates"
status: done
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: feature
area: frontend
language_feature: python
goal: npm-library-support
related: [10914, 10881]
---

## Problem

The CPython traceback formatter updates a set of line numbers. Missing
set.update obscures test failures in original unittest suites. The set
operators already implement parts of the non-mutating API.

## Plan

Share streaming updates with set construction and share the core set
algorithms between methods and operators. Match iterator consumption,
aliasing and failure behavior with CPython 3.14.6. Run upstream tests on
the direct AOT compiler and compare individual IDs with the guest.

## Result

Construction, methods, operators and in-place updates now share set
operations. Class and exception metadata needed by the original pattern
matching and dataclass suites is covered by the same guest comparisons.

Seventeen local programs exercise both backends. On the combined Python
branches, full classes in test_set and test_patma run 305 and 320 tests
respectively on each backend. These are partial suites. Dynamic generator
length and instruction introspection still prevent full module runs.
