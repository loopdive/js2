---
id: 10873
title: "Python AOT: resolve mutable builtins before iterator reduction"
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
related: [10821, 10848, 10858, 10871]
---

## Problem

The Python frontend hides builtins.__dict__ and resolves global names
against a startup snapshot. CPython allows edits to the live namespace,
including keys whose equality method consumes the iterator being reduced.

## Implementation Plan

Use one live builtin dictionary per evaluator, leaving intrinsic identities
stable for internal operations. Reuse normal Python dictionary lookup for
noncanonical keys. Resolve the factory before reading a sequence cursor.
Check rebinding, deletion, custom globals and exhausted generic aliases
against CPython 3.14.6 on both backends and run the original test_iter
suite in the tree with the other Python changes.

## Verification

The iterator cursor dependency uses the original commit of #10620.
The targeted tests exercise mutation and deletion, builtin dictionary
identity, dynamic globals, super, both list directions and the one-item
generic alias iterator. The 131 project tests include the interactive
prompt and closure, introspection and iterator suites.

The combined tree with #10610, #10620, #10627 and #10628 passes all
57 original test_iter IDs on Linear and WasmGC, including the two
CPython-specific tests with --include-cpython-only. The ordinary driver
also matches the guest on all 20 test_global cases on each backend.
