---
id: 10902
title: "Python AOT: compile CPython contextlib and unwind exit stacks"
status: done
completed: 2027-01-01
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
related: [10623, 10865, 10893]
---

## Problem

The generator splices an incomplete contextlib and omits the public export
list, ExitStack, AsyncExitStack and chdir. The original CPython test modules
stop at the missing names before running any exit callbacks.

## Implementation Plan

- Ship the complete checked CPython 3.14.6 contextlib.py as an original
  Python source and remove the generator's custom preamble and exclusions.
- Verify MethodType binding, cleanup order, exceptions, suppression,
  callback transfer and asynchronous manager entry and exit.
- Compare unmodified test_contextlib, test_contextlib_async and test_with
  on the direct backends against the guest. Report missing support explicitly.

## Result

The generated contextlib.py matches CPython 3.14.6 byte for byte.
Both direct backends match the guest's complete test_with (54) and
test_generator_stop (2) results. The 233 focused Vitest cases include
callback order, transfer, suppression, weak references, traceback lines,
directory restoration and mixed sync/async cleanup.

Full test_contextlib and test_contextlib_async remain open. The former
reaches posixpath's startswith operation, and the latter exhausted the
6 GiB Node heap. Isolated cases also expose a difference when an exception
context is explicitly cleared. Neither suite counts as a full pass.
