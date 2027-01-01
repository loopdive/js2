---
id: 10914
title: "Python AOT: rebuild slotted dataclasses through type descriptors"
status: done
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
related: [10911, 10879]
---

## Problem

The original dataclasses._add_slots calls sys._clear_type_descriptors
before it copies the class namespace and constructs a replacement type.
The evaluated frontend exposes instance dictionaries and weakrefs directly
from the storage layout. It cannot remove those descriptors independently
of storage. This also blocks asyncio.graph during imports.

## Plan

Publish the descriptors in the declaring class. Delete them through the
heap rollback log. Preserve physical storage and inherited descriptors.
Run the original CPython 3.14.6 dataclass decorator, check the results
against the guest and recheck the original dependent test modules.

## Result

The original decorator now rebuilds slotted classes, including frozen
classes, weakref slots, inherited slots and zero-argument super. The
runtime installs getset descriptors and tracks direct subclasses weakly.
Match statements use one case selector in ordinary and suspended code.
The library uses CPython's unwrap and singledispatch implementations.

Checked 14 examples per backend against the CPython 3.14.6 WASI guest.
With the pending Python changes through #10671, five complete original
test_dataclasses classes run on both backends. TestSlots,
TestZeroArgumentSuperWithSlots, TestMatchArgs, TestFieldNoAnnotation
and TestAbstract give 48 passes and two skips by default. Including
CPython-specific tests gives 49 passes and the same missing _testcapi
skip as the guest. The full module remains open. Its failure reporting
currently reaches unsupported set.update in traceback.
