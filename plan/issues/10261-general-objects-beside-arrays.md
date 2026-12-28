---
id: 10261
title: "General objects beside arrays"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
related: [9445, 10098, 10199]
---

# #10261 — General objects beside arrays

## Problem

#10199 lowered `MOST_GENERAL` from 4 to 2 for Acorn, which has structs beside a large general class. The same number
decides for a program without structs, where the accesses of its arrays count (#10098). The calendar of the playground has
5 of those beside 12 of general objects, and lost its bodies for direct calls: with `-O3`, main 5caf1880b against
b399ea452, 2026-12-28, 253,315 to 338,312 bytes on WasmGC, 352,162 to 431,785 on linear memory.

## Implementation Plan

- `MOST_GENERAL` (`classes/sealed-facts.ts`) has a number for each of the two: 2 beside structs, as #10199 measured, and
  4 beside arrays, as before.
- Correctness: `tests/issue-10261-general-objects-beside-arrays.test.ts`, and the tests of #9445, #10098 and #10199.
- Code quality: one constant, no new rule.

## Result

The calendar is back at 253,315 and 352,162 bytes. A loop with 16 accesses of a general object beside 5 of an array
takes 117 ms instead of 168 (best of twelve in turns, Node 24, two runs of the comparison), and its module 93,688 bytes instead of
117,666.

A review with fresh context timed two more programs, whose hot loops touch only general objects (general accesses to those of
arrays in the source, ms with 2 and with 4): a parser (29 to 10) 106 and 86 on WasmGC, 116 and 94 on linear memory; two classes
(22 to 8) 96 and 73, 118 and 78.
