---
id: 10821
title: "Python AOT: callable and sequence iterator protocols"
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
related: [10623]
---

## Problem

The original 3.14.6 test_iter suite exercises two-argument iter and
serializes iterators before and after consuming an element. Direct Python
accepts one argument only and its sequence iterators lack state methods.
The guest runs all 57 cases. A direct run also stops at the identity
check in operator.countOf.

## Implementation Plan

Use CPython Objects/iterobject.c and the matching WASI guest to check
sentinel comparison order, exhaustion, reentry and exception propagation.
Share the callable predicate between iter and callable. Keep iterator
state in evaluator cells so speculative control flow can roll back.
Implement indexed iterator reduction and state restoration from the same
position used by next. Exercise the original unittest methods and both
standalone backends, recording partial results separately from strict
whole-module passes. Keep upstream tests and runner thresholds unchanged.

## Results

The strict CPython 3.14.6 runner matched all 22 test_iterlen IDs on
linear and WasmGC, plus 396 IDs in the previous 27 complete modules.
The guest's test_iter module passes 57 cases. In a separate diagnostic
build with the temporary filesystem from PR #10580, 52 of those cases
passed on both backends and two skipped on the CPython implementation
guard. Three require traceback positions, finalization and a writable
builtins namespace with custom key comparison. Full test_iter remains
incomplete. Subclassing enumerate also remains open.

The direct runner and original tests are unchanged. The regression file
tests/issue-10821-python-iterators.test.ts compares the cursor, length
hint, sentinel and pickle behavior with the guest on both backends.
