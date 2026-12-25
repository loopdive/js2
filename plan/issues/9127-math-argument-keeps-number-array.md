---
id: 9127
title: "A missing element as an argument of Math keeps the array memory of numbers"
status: done
created: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: arrays
goal: performance
related: [8369, 8537, 8886, 9065, 9091]
---
# #9127 — A missing element as an argument of Math keeps the array memory of numbers

## Problem

An array of numbers is plain memory when the program sees no difference between a missing element and NaN (#8369). An
argument of `Math` is such a use, because the built-in applies ToNumber to it, but the analysis did not know that. One
`Math.floor(a[100])` made the whole array an object of the realm, also for the `push`, `sort`, `map`, `filter` and
`reduce` around it, whose callbacks were then called through the general function code.

Two places were missing:

- `numberConsumers` accepted only arguments of vector methods and of functions with number parameters;
- `lowerRealmMathCall` lowered each argument as the dynamic value, so even a proven array handed out a boxed `undefined`.

## Implementation Plan

- `realmMathPlan` already says which calls convert their arguments (unchanged `Math`, no spread, no `?.()`).
  `source-dynamic-provenance.ts` asks it once as `convertsArguments` and gives it to `numberConsumers` and to
  `vector-number-uses.ts`, where it replaces a second, looser test (any member of an unwritten name `Math`, a replaced
  method included).
- `lowerRealmMathCall` lowers its arguments with the number as hint, as unary `+` does. The conversion after it stays:
  a hint does not make a number of another value.
- `Number.parseInt` is not among them: it applies ToString, and `"undefined"` and `"NaN"` differ in base 36.
- Not covered, the array stays an object as before: `Number(a[k])`, `isNaN(a[k])`, `a[k] ?? 4` and `(s, a[k])` as an
  argument, a call with a spread, `Math["floor"]` and `Math.floor?.()`.

Acceptance: the arrays of the new tests need no realm; every other argument answers as in the JS engine; programs
without such a read keep their bytes.

## Result

A program that fills, sorts, maps, filters and reduces an array of 20,000 numbers and reads one element in `Math.floor`
(4-core cloud machine, 2026-12-24, on top of #9091): 340 to 73 ms on WasmGC, 273 to 62 ms on linear, 1.8 KB instead of
33.7 KB. The 805 programs of `scripts/prepared-byte-identity.mts` are byte-identical.
