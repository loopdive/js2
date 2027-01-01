---
id: 10892
title: "Python AOT: validate truth protocols and marshal scalar records"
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
related: [10623, 10858, 10889]
---

## Problem

The staged evaluator recursively converted invalid __bool__ results, which
could overflow the compiler stack. Boolean construction, subclass rejection,
warning handling and marshal round trips also failed in CPython test_bool.

## Implementation

- Route bool.__new__ through bool, reject subclassing and unsafe construction
  through int, and deliver keyword and arity errors as Python TypeError.
- Check implicit truth and length results while leaving direct dunder calls
  untouched. Use the same signed WASI bound for len and truth.
- Emit the bool inversion deprecation through warnings and allow inspection
  of lazily created module warning registries.
- Build the original singleton dispatch and word codec from Python/marshal.c
  with WASI SDK 29. Support individual scalar records in buffers and streams.
  Composite records, strings, code, and legacy text floats remain open.

## Verification

Run the unchanged CPython 3.14.6 test_bool module in the reference guest and
both direct Python backends. Compare all 31 case IDs with no skips. Verify
the generated kernel with --check and compare conversions, invalid data,
wire bytes and successive stream reads with the reference guest.
