---
id: 8531
title: "Linear memory: give back inside a call what a loop pass or an inner call allocated"
status: backlog
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: l
complexity: L
feasibility: hard
reasoning_effort: high
task_type: performance
area: backend
language_feature: objects
es_edition: multi
goal: performance
parent: 8529
# Not on main yet: 8513, on which this builds.
related: [8379]
assignee: "ttraenkler/claude-linear-neutral"
origin: "Project lead, 2026-12-22: save memory where the lifetime is proven, part 2"
---

# #8531 — Give back inside a call what a loop pass or an inner call allocated

## Problem

#8513 gives the memory of a call from the host back when it ends. A program that is one long call never gets there:
`array/indexOf` takes 624 MB within one run.

## Measure first

After #8530, for each program in `benchmarks/suites` and for Acorn: how many bytes are allocated in a pass of a loop or in an
inner call and provably not reachable after it, and how many are not reachable in fact. Include the time to clear the memory
given back, which the allocator needs (it hands out zeros). **If the share is small, nothing is built**, and this issue records
the numbers and the reason. How much the old sequences of grown arrays keep is only reported here, not solved.

## Implementation Plan

1. **A region in the neutral layer:** two operations around a loop pass or a call, "start" and "end, nothing new survives".
   WasmGC drops both, so its output stays byte-identical. Linear memory remembers the top of the heap and goes back to it.
2. **The proof** uses the analysis of #8530 and has to cover:
   - every reference written during the region into something older, also by the runtime: a joined string is written into its
     parts, a table grows inside an older object, a value is computed once and kept;
   - local variables of this function and of all callers that receive something new;
   - what an exception carries out.
3. **Without a proof** the check at run time of #8513 may be used only where a measurement supports it.
4. **Not part of it:** `free` for single objects, lists of free blocks, reference counts, a tracing collector.

### Acceptance

- Time and memory before and after in turns; no benchmark slower on linear memory; WasmGC byte-identical.
- A test for each way something new can survive a region, and one with the runtime's own writes. With one check removed, at
  least one fails.
- Acorn 23/23 and 2/2, random programs agree with JavaScript.
- Quality: the operations of #8513 (`call-memory.ts`) and of this issue share one module.
