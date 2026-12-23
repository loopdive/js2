---
id: 8513
title: "Linear memory: give back at the end of a call what it allocated"
status: ready
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: m
complexity: L
feasibility: medium
reasoning_effort: high
task_type: performance
area: backend
language_feature: objects
es_edition: multi
goal: ir-full-coverage
parent: 8379
related: [1856, 8381, 8456]
origin: "Project lead, 2026-12-22, item 4 of the feedback on #8379: release memory together when objects provably live only during one call"
---

# #8513 — Give back at the end of a call what it allocated

## Problem

The allocator of the linear backend never gives anything back. A parse of Acorn keeps 7.6 MB, and `string/indexOf` fills
the 4 GB of a linear memory after 13 runs (#8456). So a program that runs for long cannot use this backend yet, and every
time measured for allocation is too good or too bad: nothing is freed, but fresh pages cost more than used ones.

## Measured

An upper bound, 2026-12-22, recorded in #8379: after each run everything it allocated is cleared and the bump pointer goes
back. Time against never giving back:

| Program | Ratio |
|---|---|
| Acorn | 0.95 |
| `mixed/csv-parse` | 0.84 |
| `string/split` | 0.82 |
| `string/concat-short` | 0.57 |
| `array/find` | 0.81 |
| the other array benchmarks | 0.87 to 0.90 |
| `mixed/sieve` | 0.93 |
| the string searches | 0.90 to 1.00 |
| `array/reverse` | 0.23, because new pages for 640 MB cost more than the work |

So it is worth it for memory first and for time second.

## What stands in the way

ADR-0017 has `arena-reset` for the old linear backend. It goes back before an exported call when no global of the module
holds an object. That never holds here: the globals hold the objects of the realm.

A call may give back its memory when nothing older than the call refers to anything it made. A proof over the program alone
does not reach that, because the runtime itself writes into older objects:

- joining a string from its parts stores the result in the older string;
- values built at first use are stored in globals;
- an object that grows gets new storage, and an older object may grow.

## Implementation Plan

### 1. Measure first, with a prototype outside the tree

- **How often does it happen?** Count, per call of an exported function and per call of a function with a primitive result,
  whether a reference to a new object is written into an older one. In linear memory that is a comparison of two addresses
  with the bump pointer at the start of the call. Acorn and all of `benchmarks/suites`.
- **What does the comparison cost**, at every write of a reference? If more than about 2 %, only the writes a static proof
  leaves over get it.

### 2. The operation

- A neutral operation `region`, around the body of a call: what it allocates may be given back at its end. WasmGC puts the
  body in place, as it does for `sequence.scan` (#8493).
- Which calls get one is decided on the IR: the result is a primitive, and `src/ir/analysis/escape.ts` finds no way out for
  what the call allocates itself. A call that is not in a loop and is not exported gets none.
- Linear memory remembers the bump pointer. At the end it goes back if no older object was given a reference to a newer
  one, and clears what it gives back, because the allocator hands out zero memory.
- A write that lets something out keeps the memory of this call and of every call around it that is also older than the
  object written. The decision is per call, so a value stored once, at first use, costs one call and not all later ones.
- An exception that leaves the call keeps the memory: the value thrown may be new.

### 3. What it removes

The harness for the benchmarks that starts a new instance every 4 runs, and the note in #8379 that times of allocation are
not final, for the programs that are covered.

### Not part of it

Freeing objects while a call still runs. That needs reference counts or a collector (ADR-0017 defers it) and its own
decision.

### Acceptance

- The prototype's counts and costs are in this file before the compiler changes.
- `string/indexOf` runs 1,000 times in constant memory; the memory of 20 Acorn parses is stated next to WasmGC and V8.
- A test in which each way out (global, older object, older array, closure, string that joins its parts, exception) keeps
  what is still reachable. The same programs give the same results on both backends.
- No benchmark slower on linear memory; WasmGC output byte-identical.
- One place decides which calls get a region; the allocator stays the only owner of the bump pointer.
