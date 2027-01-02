---
id: 10955
title: "Python AOT: insert runtime values and sort by scalar keys"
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
related: [10950]
---

## Problem

The original Lib/bisect.py needs inserts whose position is known while the
value is only available at runtime. Losing that information also prevents
ordered comparisons and stable sorting under a key.

## Implementation Plan

- Normalize list indices before reading the receiver, including __index__
  side effects and the wasm32 Py_ssize_t range.
- Preserve the order of known slots and lower supported unary keys through
  the existing typed stable sort for both sorted() and list.sort().
- Use regular original-module imports for bisect. Exercise error handling,
  unbound string methods and insertion into empty lists.

## Implementation and verification

The focused regressions and related suites pass (370 tests in 22 files).
On the combined Python branches, 20 of the 23 Python-variant cases from
CPython 3.14.6 test_bisect now pass, up from 14 on the same base. Checked
the 20 IDs on linear Wasm, WasmGC and native ARM64 -O3. test_insort,
test_random and test_vsBuiltinSort remain refused. The full 46-case
module remains refused, including the unimplemented C accelerator. No
changes to the upstream tests, reference expectations or runner.
