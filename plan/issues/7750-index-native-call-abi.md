---
id: 7750
title: "Index ABI declarations for native calls during Prepared compilation"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-03
updated: 2026-12-25
priority: medium
horizon: s
feasibility: easy
task_type: implementation
area: ir
goal: ir-full-coverage
depends_on: []
related: [3673]
---

## Implementation Plan

While compiling Acorn and its 23-input driver, the CPU profile recorded
4,188 samples on the linear declaration search in `nativeCallAbiBindings`.
Index the program's validated ABI entries by binding ID once per invocation
of that function. Continue checking each call's signature and resource
identity, and preserve the order of the emitted bindings.

## Verification

On Acorn 8.16.0 the four invocations each received 724 entries and handled
353,908 lookups in total. The requested IDs and their positions account for
240,510,596 comparisons in the original linear searches.

The two compilers emitted identical 7,240,064-byte Standalone Wasm modules
on the Session B integration. Both matched all 23 reference syntax trees,
with zero imports and zero unsupported bodies. The module SHA-256 was
`952a930501fb552d759cf3792dd64f055600a34f495e6ad1c28143813732a44a`.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with PR 7779 (`d5eb4e4f63`, 2026-12-04).
