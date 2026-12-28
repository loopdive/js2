---
id: 10379
title: "Python AOT: compile frozen sets and bound membership in keyword.py"
status: done
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: frontend
language_feature: python
goal: npm-library-support
related: [9550, 9621, 9708, 10045, 10242]
loc-budget-allow:
  - src/stdlib/generated/python-library.ts
---

## Problem

The staged evaluator refuses the two bound `frozenset.__contains__`
methods in CPython's original `keyword.py`. This also blocks programs
that import the predicates before evaluating the text being tested.

## Implementation Plan

- Support immutable sets of known keys in the evaluator. Preserve
  identity on copying and reject mutation. Reuse the existing membership
  lowering for keys known only at run time.
- Bundle CPython's unchanged module. Verify both predicates and the set
  semantics on linear memory and Wasm GC without interpreter fallback.

The 67 generated lines contain the 64 lines of CPython's original
`keyword.py` and the generator's delimiters and module entry. Keeping
the single generated library allows the existing source check to verify
the same input files for the CLI and the browser.

## Result

The staged evaluator now constructs frozensets from known elements. It
shares membership checks with mutable sets, preserves immutable copies,
consumes failing iterators up to the offending item and keeps the order
of tied sort keys. Nested tuple and frozen keys use length-prefixed
components. Frozen keys compare independently of insertion order.

The bundled source matches both CPython 3.13.18 and 3.14.6 byte for byte.
Both predicates matched CPython on 203 inputs using linear memory, Wasm
GC and native ARM64. Each Wasm backend also ran one binary on all 203
runtime inputs. After integrating the ABC changes from #10352, all 231
tests across ten focused project suites passed. Both modules now use
the same immutable set representation. The combined test uses a set
of abstract methods as a key and checks abstract class instantiation
alongside the keyword predicates.

Direct evaluation of the upstream `test_keyword` now gets as far as
`unittest` and its import of `io`. The next unsupported import there
is `_collections_abc._check_methods`. The existing limit on runtime
text above U+FFFF still applies. These AOT probes use no interpreter
fallback.
