---
id: 8531
title: "Linear memory: give back inside a call what the passes of a loop allocated"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-23
completed: 2026-12-23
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
related: [8379, 8530]
depends_on: [8513]
assignee: "ttraenkler/claude-escape-analysis"
origin: "Project lead, 2026-12-22: save memory where the lifetime is proven, part 2"
---

# #8531 — Give back inside a call what the passes of a loop allocated

## Problem

#8513 gives the memory of a call from the host back when it ends. A program that is one long call never gets there:
`array/indexOf` takes 624 MB within one run.

## Measured with a prototype

2026-12-23, on the branch of #8379 at 0b2b4b093, a 4-core container, Node 22.24.0. A region around every pass of every
loop that can allocate; at the head of the next pass its memory goes back if nothing older refers to it. MB per run:

| Program | allocated in passes | given back |
|---|---|---|
| `array/reverse` | 639 | 639 |
| `array/indexOf` | 319 | 319 |
| `array/find` | 53 | 52 |
| `array/sort-i32` | 31 | 29 |
| `array/reduce` | 25 | 11, the other 14 are the array it builds |
| `string/split`, `mixed/csv-parse` | 7.9, 4.8 | all |
| Acorn, parsing itself | about 23, counted in each loop around it | nothing: the passes build the syntax tree |

So it is worth it for programs that compute in a loop and has no effect on programs that build one large result.

**A check at run time is enough.** The proof this issue asked for would have to know what every runtime body writes into
older objects. The comparison of #8513 already sees each of those writes. What it cannot see are the variables of the function
itself, and those need an analysis: which of them are read again.

**What it costs**, against the state before, each a median of runs in turns:

| Version | Loops over arrays and strings | Acorn |
|---|---|---|
| a region for each pass | 1.3 to 1.5 | 1.16 |
| only after 16 KB | 0.89 to 1.08 | 1.02 to 1.06 |
| ... and only in loops of the program, not of the runtime | see "Result" | 1.02 to 1.04 |

Most passes of loops in Acorn are in the search for a property (80 % of 760,000), where nothing was ever given back.

## Implementation Plan

| Module in `src/backend/linear/` | Change |
|---|---|
| `memory-regions.ts`, was `call-memory.ts` | regions that lie inside each other; a call from the host is the outermost |
| `live-variables.ts` (new) | which variables are read again after the head of a loop |
| `allocating-code.ts` (new) | which loops can allocate at all; the others stay as they are |
| `function-lowering.ts` | a loop with passes that give back |
| `bump-allocator.ts` | a class, so that it can be named before it is known whether the program allocates |

One mark in the neutral layer: `ofProgram` on a loop the IR lowering wrote. WasmGC ignores it, so its output is
byte-identical.

- **A region** has a small block of memory, for a call from the host a fixed one: the region around it, the address where it starts, the oldest object that got a
  reference to something in it.
- **A loop gets a region** when it has allocated 16 KB, and looks at its memory each time it has allocated 16 KB more. Before
  that it only compares the top of the heap with a local variable.
- **At the head of a pass** the memory since the start goes back unless a write into something older, a global or a live
  variable refers to it. Then it stays, and the region starts anew behind it.
- **Variables of the callers** were filled before the region began. What a function hands to its caller is a result, which is
  in a variable of the caller when that one's loop looks.
- **A write matters to several regions:** it is noted in the innermost one that began before the new object. When a region
  ends, or keeps its memory, it tells the one around it.
- **Leaving a loop** by a branch or a `return` ends its region where that is simple. An exception, a tail call, a branch table
  and a conditional branch with a value do not, and need not: the next one to end a region first ends those that are still
  open inside it. Until then, more writes are noted than necessary, never fewer.

### Not part of it

- **Regions around inner calls.** A call in a loop is covered by the loop. What is left is recursion outside of any loop.
- **Proofs instead of checks**, lists of free blocks, reference counts, a collector.
- The passes after the last look of a loop: at most 16 KB and one pass stay until something around the loop ends.

### Acceptance

- Time and memory before and after in turns; no benchmark slower on linear memory (not met for three, see "Result"); WasmGC
  byte-identical.
- A test for each way something new can survive a region, and one with the runtime's own writes. With one check removed, at
  least one fails.
- Random programs agree with JavaScript.
- Quality: the operations of #8513 and of this issue share one module.

## Result

2026-12-23, against main at 837d79f82, optimized binaries, medians of runs in turns, same answers everywhere.

| Program | Memory after 1 and 10 runs before, MB | after | Time |
|---|---|---|---|
| `array/indexOf` | 320, 624 | 16, 16 | 0.87 |
| `array/find` | 64, 112 | 16, 16 | 0.92 |
| `array/sort-i32` | 48, 80 | 16, 16 | 0.96 |
| `array/reduce`, `array/push-pop` | 32, 48 | 16, 32 | 1.00 |
| `array/slice` | 16, 16 | 16, 16 | 0.94 |
| `string/split`, `mixed/csv-parse` | 16, 16 | 16, 16 | 0.96, 0.95 |
| the other benchmarks but two | the same | the same | 0.96 to 1.04 |
| `mixed/fibonacci` | 0, 0 | 0, 0 | **1.14** |
| `string/concat-long`, 11 µs per run | 0, 16 | 0, 16 | **1.06 to 1.17** |
| Acorn, parsing itself | 18, 34 | 18, 34 | **1.03** |

**Not met: "no benchmark slower".** The loop of `mixed/fibonacci` takes 4 ns per pass, and the comparison adds 0.7 ns. It
allocates nothing, but it could: `i <= n` calls `valueOf` when `n` is an object. A loop that provably makes only numbers has
no comparison. To drop it here, the lowering would have to tell a loop that allocates only while it converts an object apart
from one that creates something. Acorn pays for the same comparison, in loops over characters and tokens.

- The WasmGC output of the 28 benchmark programs is byte-identical to main.
- `tests/issue-8531-memory-of-a-loop-pass.test.ts`: nine ways a box can outlive its pass in six shapes of loops, on both
  backends, and five single cases. With any one of fourteen checks removed, at least one test fails.
- Random programs (objects, arrays, maps, closures, strings, nested loops with every kind of exit, exceptions), with a look at
  the memory after every pass instead of every 16 KB: 728 programs with 40 inputs each agree with Node, 187 of them with the final version.
- An independent review ran another 217 programs in JavaScript and 12,700 neutral ones, some above 2 GiB, and found no memory
  freed too early. It found three checks without a test and numbers counted as objects; both are fixed.
