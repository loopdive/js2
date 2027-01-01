---
id: 10927
title: "The collector asks for an object's memory ahead of its turn"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: s
complexity: S
feasibility: medium
task_type: performance
area: runtime
goal: performance
sprint: current
related: [10191, 10783]
assignee: "loopdive/claude-tsc"
layer-budget-allow-output:
  count: 69
  reason: "2027-01-01: two queues that did not exist stand between a reference and the object it leads to. The table beside the bitmap became part of it, which took out its own address, size and loop variable."
---

# The collector asks for an object's memory ahead of its turn

## Problem

Above 256 MB the heap is compacted in place (`src/backend/linear/compactor.ts`). Marking follows the references from object to object, and
each step waits for the main memory twice: for the object's bit and for the object. In tsc with very large types the collector takes 3 of 15
seconds, V8's 1.2 (both sampled 2027-01-01). In a program with 16 million small objects that refer to each other at random, `__size_of`,
`__move` and `__follow` had 82 % of the samples, nearly all at the instruction behind a load.

## Implementation Plan

All in `compactor.ts`, and a case in the native translator:

- A reference does not mark its object at once. It asks for the word of the bitmap and waits in a queue of 16. What waited longest is
  marked then.
- A marked object is not read at once. Only its first bit is set, for which nobody has to know its size. It goes to the stack, and from there
  into a second queue of 16 when its memory has been asked for, two lines of the cache. At its turn the other bits are set and its
  references followed.
- The bytes in use before each word of the bitmap move beside that word: `__compact_place` needs both, and now waits once.
- To ask for memory is a load whose value is dropped. In native programs clang would delete it, so the translator makes it
  `llvm.prefetch`. In V8 it stays a load that nobody waits for. A load from
  shared memory stays as it is: each access to it counts. With the option `optimizer: "llvm"` clang removes the load for Wasm, so there the
  queues bring nothing and cost their bookkeeping.

Acceptance: same output, the tests of the collector pass, the program above is faster, no second path through the collector.

## Result

Native, clang 18, time of the first phase of the program above (build the graph, then 60 million short-lived objects), three runs each,
2027-01-01, base `b930780981`:

| | ms |
|---|---|
| before | 6,720 |
| objects asked for, one line of the cache | 5,050 |
| and their bits | 4,930 |
| and the second line | 3,920 |

tsc 5.9.3, trained, in turns on one box (2027-01-01). The program after also has the native stack check (#10891) and a newer main:

| | before | after | Node 25.9 |
|---|---|---|---|
| project with very large types, 2 runs | 13.97 / 14.00 s, 2,178 MB | 13.34 / 13.89 s, 2,190 MB | 13.18 s (one run) |
| 675 files, 3 runs | 1.23 / 1.18 / 1.22 s | 1.18 / 1.18 / 1.16 s | 2.12 s (one run) |

Output and status are the same as Node's on two projects. Most of what tsc's collector still waits for is in `__follow`, which also
collects the young objects below 256 MB and there reads each object once without asking for it first.

Tried without gain: not writing a reference back while marking, where it does not change (3,920 against 4,020 ms).
