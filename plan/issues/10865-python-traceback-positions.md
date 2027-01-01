---
id: 10865
title: "Python AOT: expose expression positions in tracebacks"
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
related: [10821, 10858]
---

## Problem

The guest passes all 57 cases in CPython 3.14.6 test_iter. In the direct
evaluator an exception only names a statement. CPython's traceback.py
needs the code position of the failing operation, including the iterable
expression when a for loop calls __iter__ or __next__.

## Implementation Plan

Reuse parser token ends and the frame unwinding machinery. Keep positions
stable for a given code object and express columns in UTF-8 bytes.
Exercise CPython's original traceback.extract_tb on both standalone
backends and compare with the guest. Keep incomplete suite results separate.

## Results

The official test_iter.test_exception_locations method now passes in
isolation for exceptions from construction, iterator creation and next.
The four traceback tests in test_raise pass. All 36 test_raise methods
run in a separate diagnostic excluding the destructor case pass. This is
not a whole-module pass. The full run still needs sys.unraisablehook,
object finalization and explicit collection.

The direct compiler uses the full hash-checked CPython linecache.py and
the virtual source store. Its temporary files use a deterministic clock.
The linecache suite still needs distinct escaped surrogate handling.
AOT instruction offsets index staged operations and can differ from
bytecode offsets. tests/issue-10865-python-traceback-positions.test.ts
checks guest outputs on both backends for UTF-8 byte ranges, traceback
links, context cycles, lazy loaders and temporary source files.
