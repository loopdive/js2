---
id: 10871
title: "Python AOT: finalize unreachable instances and report destructor errors"
status: done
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
related: [10821, 10858, 10865]
---

## Problem

The evaluator refuses allocation for any class with `__del__`. This stops
CPython test_iter, and test_raise also requires sys.unraisablehook to
observe an exception escaping a destructor.

## Implementation Plan

Use the existing Python root traversal and heap journal at statement
boundaries. Retain active operands, release dead objects once, honor
resurrection and leave an outer exception active. Share lifetime checks
with weak references. Keep uncertain lifetimes explicit and compare the
observable behavior to the embedded CPython guest on both Wasm backends.

## Verification

The shared release traversal covers allocation through object and container
constructors, reverse release, resurrection, reentrant exhaustion, generator
arguments, shutdown and destructor exceptions. Cycles and hidden suspension
operands still produce explicit diagnostics.

The focused suite exercises both Linear and WasmGC. In the combined tree
with the IP address, enumeration and traceback changes, the unmodified
CPython 3.14.6 test_raise suite matches all 37 guest IDs on both backends.
The full test_iter suite still reaches an unsupported builtins.__dict__
access. This is a separate module namespace and lookup issue.
