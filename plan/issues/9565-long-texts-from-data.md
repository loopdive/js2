---
id: 9565
title: "A long text is one instruction per character that V8 reads before the program starts"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
complexity: S
feasibility: medium
reasoning_effort: high
task_type: performance
area: compiler
goal: performance
related: [9059, 9435, 9564]
assignee: "ttraenkler/cold-start"
---

# #9565: long constant arrays come from a data segment

## Problem

Since #9059 a WasmGC module begins with the objects that its top-level code made. Most of them come from data already,
but what an immutable global needs, such as a literal inside a function, is an initial value, and there each character of a string is an `i32.const` of an `array.new_fixed`. Acorn has 190,725 of them,
about 150,000 in the texts of its functions, which `Function.prototype.toString` needs. V8 validates and runs them before
the program starts.

## Implementation Plan

`array.new_data` is no constant expression, but `array.new_default` is. So a long array of numbers begins empty in a
global of its own, and the start function copies the contents with `array.init_data`, before it makes any object. Types stay
as they are: the global is immutable and not null.

| Module | Change |
|---|---|
| `src/backend/wasmgc/startup/object-types.ts` | `comesFromData`: numbers, mutable, 100 elements or more |
| `src/backend/wasmgc/startup/constant-objects.ts` | such an array begins empty and is listed for the start function |
| `src/backend/wasmgc/startup/object-loader.ts`, `object-stream.ts` | the contents go to the segment that the loader's own arrays use, by the same function |
| `src/wasm/model/instructions.ts`, `src/emit/` | the instruction `array.init_data`, beside `array.new_data` |

Below 100 elements nothing changes, so a short text brings no start function into a module that has none. In Acorn a limit of 32 or 200
gave the same time.

Leaving out the texts of functions altogether was measured too. It is no faster than this.

Acceptance: programs agree with Node over several calls and instances, also after wasm-opt; no second way to write
numbers into a segment.

## Result

Node 25.9.0, 4 cores, 2026-12-25, Acorn for WasmGC, on top of #9564 (main `8f3863b98f`). Median, builds alternating.

| | main | with #9564 | with both | V8 |
|---|--:|--:|--:|--:|
| Load and start (9 runs) | 20.8 ms | 20.0 ms | 13.5 ms | |
| Until a one-line file is parsed (21 runs) | 40 ms | | 29 ms | 9 ms |
| Until Acorn's own source is parsed (41 runs) | 157 ms | 151 ms | 143 ms | |
| Warm | 30.6 ms | 31.0 ms | 30.6 ms | |
| Module | 1585 kB | 1451 kB | 1352 kB | |

The last cold row varies from 126 to 227 ms between runs.

## Review

A review with fresh context compared 26 programs and hand-made modules (arrays of i8 to f64, 99 to 60,000 elements, NaNs
with unusual bits, wasm-opt levels 2 to 4) and found no wrong result. Changed after it: the first tests passed without the
change, because a top-level text was in a data segment before; one path instead of two in `ConstantObjects.write`; a start
function that only fills arrays no longer sets up the tables of the loader; one predicate for an array of numbers.
