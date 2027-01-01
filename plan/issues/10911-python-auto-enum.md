---
id: 10911
title: "Python AOT: generate enum members in the class namespace"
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
related: [10879, 10908]
---

## Problem

The evaluated enum module lacks auto. asyncio.constants cannot construct
_SendfileMode and the dependency graph of test_functools stops during imports.
Numbers must be assigned in class body order so a subsequent statement can
use the previous value. Aliases, tuple members and custom generators share
state within the class definition.

## Plan

Use pinned CPython 3.14.6 enum source through the prepared mapping protocol.
Check values, aliases, exceptions, custom generation and IntFlag behaviour
against the guest. Retest the original dependent standard-library graph.

## Result

The prepared class mapping runs CPython's EnumDict, Enum and Flag value
generators and member lookup methods. One value index handles aliases and
ordinary lookup with equality scans for unhashable values. The public
collections.abc module now includes CPython's asynchronous protocols.

Eight programs agree with the bundled CPython 3.14.6 guest on linear and
WasmGC, including flag iteration, class-body arithmetic, unhashable aliases,
custom hooks, tuple values and descriptor binding. The focused run passed
261 tests in 12 files. Importing test_enum and the wrapper tests from
test_functools now reaches sys._clear_type_descriptors in dataclasses
via asyncio.graph. Both full modules remain outside the pass count.
