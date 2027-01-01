---
id: 11012
title: "Python AOT: support starred vararg annotations"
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
related: [11010, 11008]
---

## Problem

The CPython test_pep646_syntax doctest reaches a starred annotation
after exercising starred subscriptions. The parser refuses the first
star in the annotation and the module cannot complete.

## Implementation plan

- Accept a starred expression in the annotation of a variadic positional
  parameter, preserving its AST shape and deferred execution. Reject
  other annotation locations and parameter defaults with SyntaxError.
- Share the fixed-arity unpack logic for one item, including the bounded
  read of iterators and exact sequence error counts.
- Compare lazy values, failed retries and postponed annotation spelling
  to the pinned CPython 3.14.6 guest.

## Acceptance

Run all 117 examples in the original test_pep646_syntax on both Wasm
backends and ARM64 -O3. Preserve existing syntax and annotation coverage.

## Result

The parser preserves a starred annotation in the AST or its deferred
expression table. Evaluation shares assignment unpacking and stops after
one extra element. Postponed annotations share tuple element formatting
and retain the trailing comma of a single subscription argument.

Nine guest comparisons cover both Wasm backends and ARM64 -O3. With the
preceding Python work, the 117 original CPython examples run as one
unittest ID. The isolated branch needs earlier Python unittest support.
