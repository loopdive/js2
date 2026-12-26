---
id: 9697
title: "A text of more than 10,000 characters is built from pieces when the program starts"
status: ready
sprint: current
created: 2026-12-26
updated: 2026-12-26
priority: medium
horizon: m
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: compiler
goal: performance
related: [9024, 9059, 9565]
---

# #9697 — One global per text, whatever its length

## Problem

`array.new_fixed` takes at most 10,000 elements, so `selectNativeStringLiteral` cuts a longer text into pieces and
`buildOversizedNativeStringFlat` (`src/runtime/wasmgc/values/string-literal-bodies.ts`) joins them into a second copy at
the first use. The linear backend, which has no such limit, does the same because it lowers the same neutral module.

The copy also costs a program its finished start: what a start leaves behind may add a third of the module
(`roomIn` in `src/wasm/physical/started-module.ts`). The program that measures Acorn holds a text of 230,000 characters,
and both backends give up. Measured by the thread on the Acorn benchmark, 2026-12-26, medians of 5 to 6 processes, with the
finished start kept by hand: loading 18 to 4.4 ms on linear memory and 34 to 22 ms on WasmGC, parsing 3 to 5 % faster.

## Implementation Plan

- A text is one global with one `sequence.new_fixed` in the neutral module. The `callable` selection, the materializer and
  its global go, in the planner (`program-physical-plan.ts`, `prepared-provider-census.ts`, `native-string-values.ts`) too.
  The frozen legacy path keeps its own limit.
- WasmGC: number arrays that are too long for `array.new_fixed` begin empty and are filled from a data segment also where
  no finished start is made (a WASI command, a stored library, a start that must stay at run time). The filling code of
  #9565 (`ObjectLoader`) and this share one function.
- Accepted when a text of 230,000 characters is in the module once, a start with it is finished while compiling on both
  backends, and the same program runs as a WASI command and on a stored library.
