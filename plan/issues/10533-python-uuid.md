---
id: 10533
title: "Python runtime: build CPython's original _uuid module for WASI"
status: done
completed: 2026-12-29
created: 2026-12-29
updated: 2026-12-29
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: runtime
language_feature: python
goal: npm-library-support
related: [10410, 10471, 10530]
---

## Problem

The guest ships Lib/uuid.py but lacks its C extension. In CPython 3.14.6
test_uuid reports 62 skip events requiring the C module. WASI supplies
a clock and entropy but no system libuuid, hardware MAC address or
persistent clock service.

## Implementation Plan

Compile the pinned Modules/_uuidmodule.c unchanged. Supply its time UUID
operation from the existing guest clock and entropy channel. Serialize
time allocation across workers and discard any identity from the build
snapshot. Keep cross-process safety unknown and expose no physical
address. Check the original suite and exercise explicit arguments,
clock repetition, identity reset and failure to obtain randomness.

## Result

CPython's original C extension is now a built-in. The guest adapter
keeps timestamp allocation and the per-invocation identity together.
It uses the existing clock and entropy services, without a host MAC
or persistent cross-process state. Only the time UUID path takes the
mutex. The checks for a frozen clock, entropy failure and a restored
snapshot passed in the packaged interpreter. The application binary
grew by 709 bytes on this branch.

With the threaded build, the unmodified test_uuid passed 98 of 120
cases on Wasm and native ARM64 -O3, up from 47. The remaining 22
skips include external utilities and platform-specific checks. No
successful case was lost. Both builds retained the original Python
implementation for explicit node and clock sequence arguments.
