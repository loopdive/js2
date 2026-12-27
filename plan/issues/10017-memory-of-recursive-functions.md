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
| `collector.ts` | `atEnd`: whether the end of a function collects, and what. The move itself is shared with the other two places |
| `memory-regions.ts` | `collectingAtEnd`: the code around such a function. Ending the regions is shared with the loops |
| `allocating-code.ts` | one answer to what a function does with its memory at its end: give back, collect or nothing |
| `function-lowering.ts` | the results go into variables, so that they can move |
| `tidy-functions.ts` | a function that calls a recursive one which returns a reference is not tidy, as with a loop |

`ofProgram` on a function tells a function of the program from a runtime body, as it does on a loop.

**When it collects:** the function has allocated 1 MB, and that is enough to pay for the work: twice what lies in front of
its start, which is read, and four times as much again as the last such function kept, which was copied. A limit for the
heap, as loops have, was tried first. It let garbage of earlier calls in front of a function raise the limit again and
again: one program needed 137 MB instead of the 22 MB it had with the first version of this rule.

**Reused:** the collector, `strongComponents`, `CallGraph`, the exit code of #9205.

### Not part of it

- Recursion through a function value (`list.map(visit)`), because such a call may reach every function.
- Garbage that a function makes before it calls itself, when nothing ends in between: `check(make(d)) + sum(d, k - 1)`.

### Acceptance

- The programs with recursion stay at a few megabytes; Acorn and Octane keep their speed; WasmGC byte-identical.
- A test for each way something can outlive such a call. With one step removed, at least one fails.
- Random programs agree with JavaScript, also when every end of a function collects.
- Quality: no second way to collect or to end regions.

## Result

Linear memory, Node 22, `-O3`, main `05c131c29` against this change, 2026-12-27. Milliseconds are the median of three
processes' medians, taken in turns.

| Program | Memory, MB | Time, ms |
|---|---|---|
| `split`: halves a range, 200,000 leaves with small objects | 298 → 5.4 | 65 → 51 |
| `fold`: the same, each call returns an object | 135 → 3.1 | 25 → 15 |
| `fix`: Towers of Hanoi with an array in each call | 81 → 3.5 | 24 → 18 |
| `quick`: a quicksort that makes new arrays, 20 times | 183 → 99 | 86 → 101 |
| `grow`: builds one tree of a million nodes, all in use | 228 → 190 | 80 → 79 |
| `trees`: 1,000 calls in a chain, each leaves a tree behind | 410 → 342 | **94 → 151** |
| Acorn parses itself | 16.1 → 16.1 | 21.8 → 21.7 |
| Octane Splay, RayTrace, DeltaBlue | same | 9.3 → 9.4, 24.2 → 23.9, 8.5 → 8.7 (noise) |

`trees` is the bad case: its garbage is made on the way down, and is only collected on the way up, when nobody needs the
room any more. The rule bounds that cost: at most half a byte is read for each byte allocated.

Modules on linear memory grow by 0.4 to 1.2 kB, Acorn by 9 kB (0.6 %). `fold`, `split`, `trees`, Octane Richards and Splay
and Acorn are the same bytes on WasmGC as before.

Checked:

- 11 new tests. They fail when nothing collects, when results are not moved, when free blocks of the time before are used
  again, and without mutual recursion. The tests of #9466 fail when the regions of loops stay open.
- Without two of the parts no test fails: a recursive function that returns a reference makes its callers untidy, and the
  rule counts what the last one kept. The former is there because a function that gives everything back behind a
  collection could leave a limit too high. The latter is only about time: without it, `grow` took 190 ms.
- 681 random recursive programs agree with JavaScript, and 541 that collected after every 64 bytes (before the last change to the rule, which that mode ignores).
- The 28 test files about linear memory, normally and with a collection at every end of a recursive function.
- `scripts/prepared-backend-parity.mts`: 783 programs the same on both backends, none different.
