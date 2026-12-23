---
id: 8513
title: "Linear memory: give back at the end of a call what it allocated"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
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
depends_on: [8494]
origin: "Project lead, 2026-12-22, item 4 of the feedback on #8379: release memory together when objects provably live only during one call"
---

# #8513 — Give back at the end of a call what it allocated

## Problem

The allocator of the linear backend never gives anything back. A parse of Acorn keeps 7.6 MB, and `array/indexOf` fills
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

## Measured with a prototype

2026-12-22, a changed copy of the linear backend at fa5e4c4d51, outside the tree. Node 25.9.0, Apple silicon, load 50 to
100. Each exported call remembers the bump pointer. Every write of a reference into an object compares both addresses with
it, and a write of a newer reference into an older object is counted. The prototype left out `sequence.fill` and
`sequence.copy`; the implementation has them, and the counts did not change what is given back (see "Result").

**How often a call lets something out.** In the first run every program does: 9 to 19 writes and 11 to 14 globals in the 24
programs of `benchmarks/suites`, 87 writes and 3 globals in Acorn. That is what is built at first use. From the second run
on:

| Globals are checked | Writes into older objects | Globals that keep something new |
|---|---|---|
| at each write | 0 in all 25 programs | `array/find`, `forEach`, `map-filter` and `reduce` |
| at the end of the call | 0 in all 25 programs | 0 in all 25 programs |

The four array programs pass `this` and further arguments to a callback in globals and restore them afterwards
(`__call_fn_method_N`). So globals are checked at the end. Acorn has 288 that hold references, the benchmarks 14 or 15.

**What the comparison costs**, nothing given back: Acorn 40.2 and 41.5 ms without it, 40.9 and 40.4 ms with it. The
benchmarks 0.98 to 1.04, and the 1.03 of `mixed/fibonacci`, which writes no reference at all, shows how much of that is
noise.

**What giving back brings**, the same answers in every run. Two medians each, before and after in turns:

| Program | Memory before | after | ms before | ms after |
|---|---|---|---|---|
| Acorn, 60 parses | 466 MB | 34 MB | 45.0, 42.3 | 41.2, 39.5 |
| `array/find` | 2,288 MB | 112 MB | 30.6, 32.0 | 24.5 |
| `array/reduce` | 1,088 MB | 48 MB | 44.9, 46.9 | 40.3, 39.7 |
| `array/forEach` | 112 MB | 16 MB | | |
| `mixed/sieve` | 1,515 MB | 80 MB | 86.5, 84.6 | 77.4, 77.9 |
| `mixed/csv-parse` | 208 MB | 16 MB | 3.84, 3.91 | 3.42, 3.57 |
| `string/split` | 352 MB | 16 MB | 6.0, 5.9 | 5.0 |
| `string/concat-short` | | | 0.073, 0.070 | 0.047 |

Only the first run is kept. What is left after that is one run's own memory.

So the first plan changed: a proof on the IR is not needed for the calls of a host, because the comparison at run time costs
too little to measure; globals are checked at the end; and the calls of a host alone cover Acorn and all the benchmarks.

## Implementation Plan

No neutral operation. A call of a host is known without the IR, so the change stays in the linear backend and WasmGC is
byte-identical. Regions inside a call would need one, see below.

| Module | Change |
|---|---|
| `src/backend/linear/call-memory.ts` (new) | the function around an exported one, the check of a write, the end of a call |
| `bump-allocator.ts` | answers its top and frees everything from an address on. It stays the only owner of the pointer |
| `object-lowering.ts` | a write into a record or a sequence asks `call-memory.ts` for its check. The null test before a write moves into the same place |
| `heap.ts` | the same for `fill` and `copy` |
| `module-lowering.ts` | what a host gets is the function around the exported one, if the program allocates at all |

- **Start:** the call remembers the top of the heap, `__call_start`. The program itself calls the inner function, so no such
  call lies inside another one.
- **A write of a reference** into an object, an element or a variable of a closure compares: target older than the start,
  value newer. If so, `__call_keeps` is set. For a copy the source sequence counts as the value: what an older source refers
  to is older, too, or was noticed when it was written there.
- **End:** nothing allocated, nothing to do. Otherwise the result is looked at the same way, and so are the globals that hold
  references, but only if the call wrote one (`__call_wrote_global`) and nothing else keeps the memory already. If nothing
  keeps it, it is cleared, because the allocator hands out zeros, and the top goes back.
- **An exception or a trap** that leaves the call skips the end, so the memory stays: the value thrown may be new.
- **The decision is per call.** A value stored once, at first use, costs the memory of one call.

### Not part of it

- **Regions inside a call**, for a program that is one long call. There a proof on the IR (`src/ir/analysis/escape.ts`) has to
  choose the calls, because local variables of the callers may hold what is new. Its own issue, when a program needs it.
- **Freeing single objects** while a call still runs. That needs reference counts or a collector (ADR-0017 defers it) and its
  own decision.

### Acceptance

- Memory stays constant over many runs of Acorn and of every benchmark.
- A test in which each way out (global, older object, older sequence, `fill`, `copy`, closure, string that joins its parts,
  result, exception) keeps what is still reachable, and one in which a kept call is followed by calls that give back. Random
  sequences of calls give the same results as JavaScript on both backends.
- No benchmark slower on linear memory; WasmGC output byte-identical.
- One place decides what is kept; the allocator stays the only owner of the bump pointer.

## Result

2026-12-22, Node 25.9.0, Apple silicon, machine under load. One instance runs a program many times, before and after in
turns; median of the later runs, thread CPU time. Every run gave the same answer.

| Program | Runs | ms before | MB before | ms after | MB after |
|---|---|---|---|---|---|
| Acorn parses itself | 60 | 42.3, 40.8 | 466 | 40.0, 40.0 | 34 |
| `array/find` | 60 | 32.4 | 3,056 | 23.5 | 112 |
| `array/forEach` | 60 | 2.70 | 144 | 2.40 | 16 |
| `array/indexOf` | 60 | 364 | full after 13 runs | 312 | 624 |
| `array/map-filter` | 60 | 6.40 | 288 | 5.73 | 16 |
| `array/push-pop` | 60 | 42.7 | 1,210 | 38.6 | 49 |
| `array/reduce` | 60 | 44.9 | 1,440 | 40.8 | 48 |
| `array/reverse` | 14 | 1,646 | full twice | 1,548 | 1,232 |
| `array/slice` | 60 | 7.07 | 464 | 6.32 | 16 |
| `array/sort-i32` | 60 | 46.1 | 2,064 | 38.5 | 80 |
| `mixed/csv-parse` | 300 | 4.07 | 1,376 | 3.33 | 16 |
| `mixed/matrix-multiply` | 300 | 17.8 | full once | 14.3 | 48 |
| `mixed/sieve` | 300 | 89.0 | full twice | 79.1 | 80 |
| `string/split` | 300 | 5.93 | 2,272 | 5.16 | 16 |
| `string/concat-short` | 5,000 | 0.069 | 1,536 | 0.044 | 16 |
| `string/concat-long` | 5,000 | 0.009 | 176 | 0.007 | 16 |
| the other string benchmarks | 300 | | 16 to 96 | 0.92 to 0.98 of the time | at most 16 |
| `mixed/fibonacci`, `mixed/text-search` | 300 | 0.634, 1.454 | 0, 16 | 0.648, 1.433 | 0 |

- `array/reverse` gains 6 %, not the 77 % of the upper bound: one run needs 1.2 GB, so most of its pages are new either way.
- After `wasm-opt -O3` the same: 0.75 to 0.92 of the time in the nine programs measured.
- **An instance that runs a program once or twice gains nothing:** 0.98 to 1.01 of the time for the first run, 0.93 to 1.01
  for the next two (`array/find`, `reduce`, `map-filter`, `string/split`, `mixed/csv-parse`; 25 instances each).
- **Small calls**, ns per call from the host, median of 21 rounds in turns. The review found that the first version looked at
  every global after each call that allocated; now it does so only if the call wrote one:

| Call | before | first version | now |
|---|---|---|---|
| nothing | 16 | 18 | 18 |
| two small objects that die, 300 globals | 139 | 543 | 121 |
| one object stored in an older array, 300 globals | 71 | 510 | 75 |
| every one of 300 globals written | 22,568 | 23,218 | 23,055 |
| Acorn's driver, `item` (288 globals) | 463 | 967 | 496 |
| Acorn's driver, `field` and `item` | 1,103 | 2,057 | 1,174 |

- **Size:** Acorn 4,196,355 → 4,209,083 bytes, `string/trim` 86,957 → 88,149. WasmGC: all 24 benchmarks byte-identical, and
  Acorn with the first version; what changed since is in `src/backend/linear/` only.
- **Correct:** Acorn 23/23 files and 2/2 API cases on both backends. `tests/issue-8513-call-memory.test.ts`: 38 of 38. Each way
  out is tested at the start of the memory, across 2 GiB and above it, and 4,000 random calls agree with JavaScript. Each of
  15 changes to the checks (one left out, or an address compared as a signed number) makes at least one test fail.
- `scripts/prepared-backend-parity.mts`: 805 programs, 764 behave the same, 41 refused by both, 0 different.
- The memory of WasmGC and V8 for the same runs is not measured.
