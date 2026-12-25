---
id: 9030
title: "Prepared path: the variables of an escaped global object are reached through their entries"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
related: [7354, 7609, 8857, 8981]
---

# #9030: global variables without a search by name

## Problem

`BenchmarkSuite.suites.push(this)` in Octane's `base.js` lets the global object escape. From then on every top-level `var`
of the Script is a property that unknown code can reach, and each read and write of one searches the global object by
name. In the profile of Octane's mandreel, whose compiled C keeps its machine state in such variables, 39 % of the time
was in that search (main 65b90ccfef plus #8981, 2026-12-24).

## Implementation Plan

The realm defines each of these variables while it starts, as a data property that is not configurable. It can neither be
deleted nor become an accessor, and the property table keeps its `$PropEntry` for good, also when the table grows. So:

- one mutable Wasm global per variable that the program names holds its entry, set at the end of the realm's
  `initialize` with the realm's own lookup (`findOwn`);
- `[object, name, object, call get]` becomes the load of the entry's value;
- `[object, name, value, object, call set]` becomes a call that stores the value where the entry is writable, and
  answers whether it did, as `set` does. Sloppy and strict code go on from that answer as before.

Modules:

- `src/backend/wasmgc/program/global-variable-cells.ts`, the pass. It runs on the neutral module, beside the other passes of
  `fused-property-read.ts`, so WasmGC and linear memory both get it.
- `src/backend/wasmgc/program/operand-start.ts`, where the code of an operand begins, because the value of a write is any
  expression.
- Reused: `literalLocals` of `receiver-helper-sites.ts` finds the locals that hold the object or a name. It now also accepts
  a local that is written more than once with the same global.

Acceptance: the same answers as node on both backends for reads and writes by name and through the object, read-only
variables in sloppy and strict code, attempts to delete or redefine, compound assignments, generators and exceptions; no
search left in a function that only uses such variables; mandreel faster, nothing else slower. Code: one module per concern, no second lookup or
scan where the shared one serves, no function past its size budget.

## Result

Node 22.24, WasmGC, standalone, 2026-12-24, before and after on the same cloud machine:

| Program | Before | After |
| --- | --- | --- |
| mandreel, second run | 11.4 and 12.3 s | 5.3 and 5.7 s |
| navier-stokes | 105 to 107 ms | 100 to 104 ms |
| crypto, raytrace, richards, deltablue | | within the noise |
| 7.5 million updates of one variable in a loop | 254 to 300 ms | 140 ms |

- What is left of `js.object.set` and `js.object.get` in mandreel's profile is under 3 %. Its largest part is now the access
  to typed array elements by name of the general path (about 47 %).
- `Object.freeze` of the global object ends at a run-time abort, before and after; the tests make single variables read-only.

## Review

An agent with fresh context compared 31 programs of its own with node and with the pass switched off, and found no wrong
result. Its findings are fixed: the test of the emitted code could not fail, the slots of the variables are collected by a
function of their own, one test helper was a copy, two names and one comment were unclear.
