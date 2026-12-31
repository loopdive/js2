---
id: 10791
title: "Reads of an array's length and methods stay short in a program with a proxy"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: easy
reasoning_effort: medium
task_type: performance
area: codegen
language_feature: none
goal: performance
related: [9593, 9600, 9718, 9685]
---

# #10791 — Reads of an array's length and methods stay short in a program with a proxy

## Problem

`array.length` comes from the array itself, and a method such as `push` from Array.prototype behind a few tests (#9593).
`fusePropertyReads` applied both only where it fused a read with the choice of its receiver. Where a receiver may be a proxy,
no read has that form (#9600), so a program with one `new Proxy` looked every `length` up in the array's table. In the native
`tsc`, checking `src/wasm/model` of js2, 40 % of the samples in `__read_wide_key`, 6.5 % of all, were reads of `length` (12-31).

## Implementation Plan

- `src/backend/wasmgc/program/fused-property-read.ts`: the way without fused reads (`direct`) runs `specializeArrayReads` and
  `keepUnchangedLengths` too, on the packed module and before the keys get places.
- `array-reads.ts`: the fused reader is optional.
- No layer grows. A program without a proxy keeps its bytes.

## Result

Node 25.9, best of 7, two runs each in turns, a program with a proxy, 12-31:

| ns each | before | after |
|---|---|---|
| `length` of 300 arrays, in a call through a value, WasmGC | 17.3, 17.4 | 12.4, 12.2 |
| the same, linear memory | 14.7, 14.6 | 10.3, 10.5 |
| `push` of a number, WasmGC | 24.8, 25.2 | 14.3, 14.6 |
| the same, linear memory | 22.0, 22.0 | 11.6, 11.7 |
