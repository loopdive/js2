---
id: 10945
title: "Python AOT: expose stat tuples and validate filesystem paths"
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
related: [10928, 10938]
---

## Problem

The staged filesystem exposes a mutable object with a private constructor.
CPython programs pass a sequence to posix.stat_result, compare tuple slots
and read the higher precision timestamps by name. Short paths also bypass
the filesystem encoder and reach lookup with invalid Unicode.

## Implementation Plan

Use CPython 3.14.6's WASI struct sequence layout from Modules/posixmodule.c
and Objects/structseq.c. Share construction across descriptors and paths,
keep timestamps separate from their integer tuple slots and preserve
surrogateescape at the filesystem boundary. Compare constructor results,
errors and snapshots with the pinned guest and run unmodified test_posixpath
on both direct backends in combination with the other Python branches.

## Implementation and verification

Share a single immutable tuple layout across the constructor, filesystem
nodes, read-only sources, sockets and pipes. Expose read-only fields and
preserve the separate integer, fractional and nanosecond time values.
Check paths at entry to the UTF-8 filesystem as in the guest's paths.c,
retaining raw bytes under /tmp. Propagate codec exceptions that carry
Python constructor arguments across library frames.

The combined Python tree ran all 94 cases of test.test_posixpath on direct
linear and WasmGC. Each ordinary run passed 87 and skipped seven. A separate
run enabling CPython details with random already imported passed 88 and
matched all six guest skips. The cold detail driver still refuses runtime
random initialization inside try. These are partial-reference results,
outside the completed-module count. Seven focused programs matched the guest
on native ARM64 at -O3, including 2,918 identical output bytes.
