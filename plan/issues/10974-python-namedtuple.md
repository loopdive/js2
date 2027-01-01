---
id: 10974
title: "Python AOT: support typing.NamedTuple and class base resolution"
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
related: [10623, 10879, 10969]
---

## Problem

The original test_statistics import stops in _pyrepl.utils at typing.NamedTuple.
A class-based named tuple needs the base resolution protocol and the class
annotation provider while the metaclass constructs the replacement tuple.

## Implementation Plan

- Extract the original NamedTuple implementation from the pinned CPython
  typing.py in scripts/python-streams.mjs. Use collections.namedtuple for
  field descriptors, signatures, defaults and construction.
- Resolve __mro_entries__ before choosing a metaclass in classes.ts. Share
  deferred annotation evaluation with prepared namespaces in deferred.ts.
- Check original CPython use sites, generic user-defined class hooks, and
  both forms of NamedTuple against the 3.14.6 WASI guest on both Wasm backends.
  Re-run the strict module checker and report incomplete results separately.

## Resolution

Use the pinned typing implementation for functional and class named tuples.
Resolve replacement bases once, retain the original bases, and expose the
deferred annotation provider to the metaclass. Share class layout and
allocator checks and preserve tuple payloads across pickle protocols.

The 679 focused Python tests passed on this branch. With the pending Python
PRs applied, the unchanged NamedTupleTests class extracted from CPython
3.14.6 matched all 21 guest test IDs and outcomes on linear Wasm, WasmGC
and native arm64 -O3. This is a class-level result only. The standalone
branch still needs set.update in traceback. The combined strict module run
passed test_bool, test_binop and test_fractions on both Wasm backends.
test_statistics now stops at itertools.groupby and remains incomplete.
