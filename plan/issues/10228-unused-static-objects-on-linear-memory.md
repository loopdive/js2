---
id: 10228
title: "Linear memory: a module holds only the static objects its code can reach"
status: done
completed: 2026-12-28
sprint: current
created: 2026-12-27
updated: 2026-12-28
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: backend
goal: performance
related: [9024, 9441, 10220, 10221]
---

# #10228 — Static objects that no code reaches

## Problem

`console.log(hello())` took 16,772 bytes on linear memory with `-O3`, 11 KB of them data, against 0.8 KB on WasmGC. The
data are objects and texts of built-ins that the program never reaches. The backend lays all initial objects out in
memory, the start runs while compiling, and then the functions that nothing calls lose their code, but the data stays.
wasm-opt can't tell which bytes are in use.

## Implementation Plan

- `evaluated-startup.ts` finds the code that is left first, and with it the integers that it names: code holds the
  address of a static object as a constant. `LiveCode` (shared with the WasmGC backend) reports both.
- `live-heap.ts` starts from those integers and the variables, not from all static objects. An integer that only happens
  to be such an address keeps an object more. Objects stay where they are; what nothing refers to becomes zeros.
- The collector walks static data block by block, so each gap becomes one block, a sequence of numbers.
- A variable that only the collector's own functions read (`ModuleSink.rootVisitor`) has no use, so it starts as null.
- A module without top-level code gets the same.
- Correctness: `tests/issue-10228-unused-static-objects.test.ts`, the tests of #9024, #9441 and other linear memory tests.
- Code quality: one walk over the objects in place of a second one, one `null(type)` for the lowering, the caches and the static image.

## Result

Bytes with `-O3` on linear memory, 2026-12-28, main f09f71ab4 and after:

| Program | Before | After |
|---|---|---|
| `console.log(hello())` | 16,772 | 5,337 |
| Calendar of the playground | 432,488 | 353,714 |
| Function of a number, no top-level code | 24,394 | 19,783 |
| Function that logs a number | 73,719 | 71,394 |
| Number list to string list | 215,398 | 214,720 |

The last two hold every built-in until #10221 lands, so nearly all of their data is in use.

The review found that a program that addresses its memory itself lost the room for its objects. Where memory ends and
what is in it is now decided in one place, `ModuleLowering`.

## Left open

- Modules whose start stays at run time, WASI commands and builds without optimization keep their data.
- About 4 KB of hello are the collector.
