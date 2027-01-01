---
id: 10879
title: "Python AOT: honor metaclass calls, prepared class mappings and descriptor lookup"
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
related: [10352, 10775, 10876]
---

## Problem

The staged frontend refuses the call and mutation hooks on CPython's EnumType.
It also executes the class body in a fresh dictionary even if the metaclass
prepared a namespace. This loses the writes tracked by EnumDict.

## Implementation plan

- Separate implicit class calls from direct allocation via type.__call__.
- Route class creation through __prepare__ and keep the original mapping for
  class body lookups, writes, locals() and the metaclass constructor.
- Dispatch metaclass descriptors and special methods with the correct receiver.
  Share the class hierarchy between __mro__ and type.mro().
- Extract DynamicClassAttribute from the pinned CPython types.py and preserve
  Python exceptions from application callbacks in library frames.

## Validation

Compare both AOT backends with the embedded CPython 3.14.6 guest on the
unmodified test_typechecks, test_subclassinit and test_dynamicclassattribute
modules. Record skips separately from complete module results.

## Results

Both Linear and WasmGC matched all 6 test_typechecks and all 17
test_subclassinit cases. Of 12 discovered test_dynamicclassattribute
cases, both engines passed the same 11 as the reference guest. The
upstream __doc__ guard skips the slots case on all three engines.

On the base revision the PyTorch module fixture stopped at Tensor.__hash__
when tracking parameters. Hashing by identity and restoring OrderedDict
type and weak reference support let the original fixture finish. All
253 scoped checks passed. The original enum.py still needs object method
descriptors before the direct frontend can use it in full.
