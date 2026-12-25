---
id: 9499
title: "Prepared path: a generator's states follow each other directly, so that engines translate it in time"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: hard
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
depends_on: []
related: [8128, 8137, 9485]
loc-budget-allow:
  # 2026-12-25: the values a catch entry needs are declared and checked like a suspend's.
  - src/ir/core/async-plan.ts
  - src/ir/analysis/async-plan.ts
---

# #9499: the control flow of a frame's states

## Problem

The resume function of a generator or async function was one loop that compared the state's number with every state in
turn, and every edge between two states went through its head. guest271314's Node.js native messaging host
(`nm_nodejs.js`, unchanged) has an async generator of 1,084 states. Measured on 2026-12-25 with Wasmtime 52.0.1, WasmGC:
its resume function alone took 40.9 s to translate, the whole module 46 s, so the host never answered within the 30 s of
his benchmark.

Two causes, each measured by editing the module:

- Every value that crosses states is live at the loop's head, so in every state (without the exception edges: 9 s).
- Each call in a `try` has an edge to the catch, which carries all of those values again: 3,237 calls (31 s).

## Implementation Plan

| Module | Change |
|---|---|
| `src/runtime/wasmgc/frame/state-control.ts` (new) | the states as nested blocks by their dominators (Ramsey, "Beyond Relooper"). Only what a resume, a handler or a back edge enters goes through the dispatch, a `br_table` |
| `src/runtime/wasmgc/frame/prepared-frame-dispatch.ts` | hands its states to it. The catch finds the handler by a `br_table` in place of one comparison per protected state |
| `src/ir/core/async-plan.ts`, `src/ir/analysis/` | a handler declares the values its catch entry needs (`live`), as a suspend does, and the verifier compares them |
| `src/backend/wasmgc/async/prepared-async-frame-adapter.ts` | those values are written to the frame where they are defined, and the catch entry restores them. The catch clears the locals, so that nothing crosses the exception edges |

- **Depth is bounded.** Nested blocks alone would be as deep as the function is long, and the compiler's own passes walk
  them by recursion. So the dispatch's arms stand in groups of 64, and it also takes one state on each stretch of 256.
  The review found the first version crashing on a generator of 1,500 yields.
- **Reused:** the frame's spill fields, `restore`, `frameEntries`, `asyncPlanLiveIn`.
- **Removed duplicate:** one check compares the declared live values of suspends and handlers; one `define` writes a
  value, in place of five `local.set`.
- Both backends share this code, so linear memory and native programs get it too.

Acceptance: the same answers as before; the resume function translates in about a second; no deep nesting for long
functions; no duplicate dispatch.

## Result (2026-12-25)

`nm_nodejs.js`, WasmGC, Wasmtime 52.0.1, cloud machine with 4 cores:

| | before | after |
|---|---|---|
| translating `getMessage`'s resume function | 40.9 s | 0.86 s |
| translating `main`'s | 7.1 s | 0.27 s |
| 64 MiB in guest271314's benchmark | no answer in 25 s | 0.55 s |

The figures were taken on a merge with #9485, whose branch can run this host on WASI.
A generator loop of 20 million turns with a `try` in it (one run each): WasmGC 878 to 550 ms, linear memory 777 to 584 ms.
1,500 `yield`s in a row and 500 `if`s with a `yield` each compile in 16 to 19 s. 1,500 random generator runs (nested `try`,
labelled loops, injected `throw` and `return`) answer as node does on both backends.
