---
id: 10017
title: "Linear memory: a recursive function frees what is no longer in use when it ends"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: backend
language_feature: recursion
es_edition: multi
goal: performance
parent: 8529
related: [8531, 9205, 9441, 9466, 9568, 9857]
depends_on: [9466]
assignee: "ttraenkler/claude-recursion-memory"
origin: "Project lead, 2026-12-26: free memory early with the effects of calls. Measuring it showed that they prove nothing more, and this gap."
loc-budget-allow:
  # 2026-12-27: one flag of a function, beside `runsLoopPasses`, which takes the same way.
  - src/wasm/model/module-records.ts
  - src/wasm/physical/module-reservations.ts
  - src/ir/prepared-program/program-native-invocation.ts
---

# #10017 — A recursive function frees what is no longer in use

## Problem

The task was to use the effects of calls (#9857) to free memory earlier on linear memory. Measured on main `05c131c29`,
with counters in the lowered module and a scan of the heap where functions end, for eight everyday programs:

- **The effects prove nothing more there.** Nearly every function that allocates reaches an operation on a value of unknown
  type: `a.b`, `a[i]`, a method call. Each of those may run a getter, throw, or write a reference into an older object. So
  no caller knows that nothing stays. Where the proof does work, `tidy-functions.ts` has it already.
- **Loops are fine.** Most of the programs stay at 1 to 3 MB, because a loop gives back or collects (#8531, #9466).
- **Recursion without a loop around it frees nothing** before the outermost call ends. A program that takes 200,000 leaves
  by halving a range needs 298 MB, and larger inputs stop at 4 GB. #9466 names this limit.

## Implementation Plan

Where a function ends, everything it has allocated lies behind one address, as in a loop (#9466). Only its results,
globals and older objects can lead there, and the collector already knows how to follow those.

| Module in `src/backend/linear/` | Change |
|---|---|
| `recursive-functions.ts` (new) | the functions of the program that lead back to themselves by calls that name their function |
| `collector.ts` | `isDueAtEnd` and `atEnd`, beside `isDue` and `inLoop` for a loop. The move itself is shared with the other two places |
| `memory-regions.ts` | `collectingAtEnd`: the code around such a function. Ending the regions is shared with the loops |
| `allocating-code.ts` | one answer to what a function does with its memory at its end: give back, collect or nothing |
| `function-lowering.ts` | a function may have three ends; the code of the new one is a helper for each kind of result |

`ofProgram` marks a function that was lowered from source, as it does a loop. That includes what the runtime has in
JavaScript, such as the function behind `JSON.stringify`, so deep JSON frees memory, too.

**When it collects:** the function has allocated 1 MB, and four times as much as the work costs. The work is to read what
lies in front of its start, and to copy what is in use: twice what the last such function kept. What lies in front does not
count when the function has allocated half of the addresses that are left, because then there would soon be no room for the
copies.

The functions that have ended since the last collection must have allocated as much as the work, too. In a chain of calls
that allocate on the way down, all memory is there before the first one ends. Collecting on the way up only costs time.

A limit for the heap, as loops have, was tried first. It let garbage of earlier calls in front of a function raise the limit
again and again: one program needed 137 MB instead of 22.

**Reused:** the collector, `strongComponents`, `CallGraph`, the exit code of #9205.

### Not part of it

- Recursion through a function value (`list.map(visit)`), because such a call may reach every function.
- Garbage that a function makes before it calls itself, when nothing ends in between: `check(make(d)) + sum(d, k - 1)`.

### Acceptance

- The programs with recursion stay at a few megabytes; Acorn and Octane keep their speed; WasmGC byte-identical.
- A test for each way something can outlive such a call. With a step removed that answers depend on, at least one fails.
- Random programs agree with JavaScript, also when every end of a function collects.
- Quality: no second way to collect or to end regions.

## Result

Linear memory, Node 22, `-O3`, main `05c131c29` against this change, 2026-12-27. Milliseconds are the median of three
processes' medians, taken in turns.

| Program | Memory, MB | Time, ms |
|---|---|---|
| `split`: halves a range, 200,000 leaves with small objects | 298 → 5.4 | 66 → 51 |
| `fold`: the same, each call returns an object | 135 → 3.1 | 27 → 16 |
| `fix`: Towers of Hanoi with an array in each call | 81 → 3.5 | 25 → 18 |
| `quick`: a quicksort that makes new arrays, 20 times | 183 → 120 | 87 → 94 |
| `grow`: builds one tree of a million nodes, all in use | 228 → 190 | 75 → 79 |
| `trees`: 1,000 calls in a chain, each leaves a tree behind | 410 → 411 | 94 → 103 |
| `levels`: 400 calls in a chain, each holds a tree until it returns | 711 → 711 | 144 → 145 |
| Acorn parses itself | 16.1 → 16.1 | 21.8 → 20.0 (noise) |
| Octane Splay, RayTrace, DeltaBlue | same | 9.3 → 9.5, 24.2 → 24.3, 8.6 → 8.6 |

In Acorn and the Octane programs Richards, DeltaBlue, Splay, RayTrace, NavierStokes, Crypto and RegExp no recursive function
allocates 1 MB in one call, so none of them collects at an end.

**Where it gets worse:**

- `quick`, `grow` and `trees` take 5 to 10 % longer: each end looks how much was allocated, and some collections find little.
  The first version made `trees` and `levels` 1.6 to 1.7 times slower. The second condition of the rule repaired that.
- Copies need room beside the originals.
- Each recursive function that allocates has one more local. The greatest depth before the stack overflows: 9,032 → 8,642
  (returns an object), 5,957 → 5,664 (texts), 37,541 → 37,541 (nested arrays).
- Modules on linear memory grow by 0.3 to 1 kB, Acorn by 2.2 kB (0.2 %).

**Checked:**

- 11 new tests. At least one fails when nothing collects, when results are not moved, when free blocks of the time before are
  used again, when a region stays open that an exception left, and without mutual recursion.
- No test fails without the parts that only save time or room: what the last function kept, what the ended
  ones allocated, how little room is left, and the lower limit for loops after a collection. Without the first, `grow` took 190 ms.
- 438 random recursive programs agree with JavaScript, and 684 that collected after every 64 bytes.
- The tests about linear memory, also with a collection at every end of a recursive function. One test fails in that mode:
  #9616 stops the program at each call, there also within the collector. A real stop cannot happen there, because the
  collector tests the stack before it begins. With its functions left out, that test passes.
- `scripts/prepared-backend-parity.mts`: 783 programs the same on both backends, none different.
- On WasmGC `fold`, `split`, `trees`, Octane Richards and Splay and Acorn are the same bytes as before (compared at
  `05c131c29`; what came later touches only `src/backend/linear/`).

**Review:** a reviewer with fresh context found no wrong answer in 11 programs with a collection at every end, but this:

- A recursion that keeps more than 1.3 GB copied all of it at each return: 82 s instead of 4. The rule left out the cost of
  the copies when little room was left. Fixed; the program takes 4.2 s, as on main.
- 12 to 17 % less depth. The results were in locals of each function; the code at the end is a helper now.
- The test for open regions passed without the code it was for. Replaced.
- A rule in `tidy-functions.ts` that nothing needs. Removed.
- What `ofProgram` means, the missing part of ADR-0017, the bad cases of the table, and the structure of `atEnd`. Fixed.
