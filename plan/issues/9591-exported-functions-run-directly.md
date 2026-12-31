---
id: 9591
title: "Exported functions have typed bodies for direct calls"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: functions
goal: performance
related: [9045, 9115, 9512, 9530, 9609]
---

# #9591: exported functions have typed bodies for direct calls

## Problem

A call of a function by its name runs a typed body since #9609, but not where the function is exported: `isTypable` refuses
every modifier, and `export` is one. `export function amountAt(i) { return amounts[i]; }`, the usual way to let another
file read a list, therefore gives a boxed value on every call.

## Implementation Plan

- `sealed-callables.ts`: `export` and `default` say nothing of a function's body, nor do
  `private` and `override`. `async` and `static` do. `hasModifier` asks for the two, no second path. An importer already finds the function (#9165), and #9609 has the call.
- Acceptance: same answers as the JS engine; `check:speed` no slower.

An earlier version of this issue built direct calls by name itself. #9609 landed first and does it, so that is gone.

## Result

2026-12-31 against main c3ff185da4, Node 22, `wasm-opt -O3`, one read of a list element through an exported function in a
loop of another file (guarded build, a program with a class):

| | before | after |
| --- | --- | --- |
| WasmGC | 3.9 ns | 1.7 ns |
| linear memory | 5.6 ns | 2.5 ns |

`check:speed`: the same code for all eight programs.

## Not done

- Modules that import each other in a circle, and a program where a default export without a name takes an instance, have
  no typed bodies, as before.
- In a program without a class whose lists are all made at its start, lists are still general objects (7 ns): `mayHaveLayouts`
  leaves them out on purpose, since most such lists are tables and the analysis costs compile time.
- Strict code that returns a call to a function with `arguments` keeps its frame, so 300,000 such calls in a row end the
  stack. Main does so too.

## Review with fresh context

147 programs of several modules against Node, on both backends and also as guarded builds: no answer that main does not
give. It found that a set of modifiers doubled `hasModifier`, and asked for tests on linear memory and of a call by the
host; all done.
