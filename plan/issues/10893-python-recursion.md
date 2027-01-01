---
id: 10893
title: "Python AOT: enforce recursion limits and trace Python frames"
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
related: [10623, 10828, 10865]
---

## Problem

The standard library cannot bound recursion through sys. Importing the
optional internal test extension stops evaluation before test.support can
count the caller's frames on builds without this extension.

## Implementation Plan

- Move the runtime bindings for sys out of program.ts. Validate limits
  using the Python index protocol and the target C integer range.
- Account for active Python frames and preserve independent host limits.
  Record limit changes in the reversible heap.
- Resolve supplied modules before reporting an absent test extension.
- Deliver call, line, exception and return events via sys.settrace.
  Derive co_lines() and f_lasti from the existing code position table.
  Preserve local trace callbacks, line suppression and the GC enable flag.
- Check every case in the original CPython 3.14.6 test_richcmp on both
  direct backends against the bundled guest, including recursive UserList
  comparisons. Exercise invalid arguments and repeated overflow separately.

## Verification

The stock CPython 3.14.6 Wasm guest passed all 11 test_richcmp cases both
with and without its separate C test extensions. Both direct backends
matched its output for the four complete classes covering 10 cases and
18 cases of test_sys_settrace.TraceTestCase. The selections use original
unittest methods. Neither module counts toward complete coverage.

The full direct test_richcmp run still refuses a runtime complex key in
DictTest.test_dicts at line 285. The trace interface does not implement
opcode events or jumps via f_lineno. The GC switch records automatic
collection policy, with explicit collect() independent of that flag.
It does not add a periodic collector. Host stack and compile-time safety
limits remain independent of the visible Python limit.
