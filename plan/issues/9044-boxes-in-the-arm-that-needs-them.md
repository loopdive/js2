---
id: 9044
title: "Prepared path: a number is boxed in the arm that needs the box"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
related: [8536, 8552, 8863, 8954, 9036]
---

# #9044: boxes in the arm that needs them

## Problem

`a[i]` with a Number `i` asks whether `a` is an object with elements, and reads the element with `i` as it is. Only the
general access behind that test takes `i` as a value. The value was made in front of the test, so every access of a loop
computed a box, and allocated one for an `i` outside the range of small integers, that nobody read.

## Implementation Plan

- New pass `src/ir/passes/sink-boxed-numbers.ts`, the last one of the program middle end, for the native number carrier. A
  box whose uses are all in one arm of an `if` moves to the start of that arm, as deep as arms alone lead.
- A box is pure and its operand is an SSA value, so the move is right for every program. No path makes more boxes than
  before: one that both arms use stays in front of them, and none enters a loop.
- It works on every such site, not on a list of access forms, so the sites (#8954, #8863) stay as they are.

Acceptance: unit rows for where a box goes and where it stays; node's answers on both backends; no program larger; numeric
loops over ordinary arrays faster.

## Result

Node 22.24, WasmGC, standalone, 2026-12-24, on top of #9030, #9036 and #8954, lowest three of 15 runs, two rounds:

| Program | Before | After | Size |
| --- | --- | --- | --- |
| navier-stokes | 90 to 92 ms | 78 to 83 ms | -0.2 % |
| crypto | 201 to 207 ms | 197 to 201 ms | -0.2 % |
| raytrace | 61 to 62 ms | 61 to 63 ms | -0.1 % |
| mandreel | 2.83 to 2.88 s | 2.79 to 2.99 s | -0.9 % |

## Review

An agent with fresh context found no wrong result: switch, labels, nested `try`, generators, closures and async functions
agree with node. Fixed after it: a use cost the square of its nesting depth, boxes for one arm the square of their number, an
arm was named by its list, which two arms can share, and an empty arm took no box.

An arm whose other side throws gets no box: moving it there saves nothing, and `new C(n)` keeps the shape that the
shortcut for constructing compact records recognizes (`tests/issue-8084-guarded-record-construction.test.ts`).
