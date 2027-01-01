---
id: 11003
title: "Python AOT: expose CPython builtin documentation to doctest"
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
related: [10999, 11001]
---

## Problem

The original doctest finder reads __doc__ on strings from __test__.
This currently refuses evaluation in five upstream test modules.

## Implementation Plan

- Extract documentation and text signatures from the pinned CPython WASI guest
  into a reproducible TypeScript table. Keep the guest out of AOT execution.
- Share builtin documentation lookup between types and their instances.
  Preserve user-defined documentation, descriptors and shadowing.
- Compare both Wasm targets with CPython and retry the original doctest suites
  together with the pending Python import and inspection changes.

## Acceptance

Match CPython's documentation and signature values, including None and
absent attributes, without changing unrelated attribute reads.
