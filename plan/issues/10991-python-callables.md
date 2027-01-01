---
id: 10991
title: "Python AOT: support callable instances in operator and inspect"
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
related: [10984, 10922]
---

## Problem

The original test_operator stops in unittest when an operator.attrgetter
instance has no `__name__`. Ordinary callable objects need both normal
attribute lookup and signatures that reflect the descriptor in their class.

## Implementation Plan

- Preserve Python's missing-attribute behavior on callable instances.
- Follow the callable protocol in inspect and check the original operator
  suite against the CPython 3.14.6 WASI guest on both Wasm backends.

## Implementation and verification

The AOT evaluator shares special-method lookup for implicit calls and
context managers. String identity now distinguishes aliases, interned
names and newly allocated equal strings. The pinned CPython sources
provide partial, partialmethod, Placeholder and partial signature binding.
Restoring an instance dictionary preserves aliases and separate slots.

The combined Python work passed all 110 original test_operator cases
on linear Wasm, WasmGC and ARM64 -O3, including pickling in all six
protocols. The same targets passed 57 test_iter cases including the
two CPython-only methods. The standalone branch still needs the decimal
import support in #10728 to load test_operator.
