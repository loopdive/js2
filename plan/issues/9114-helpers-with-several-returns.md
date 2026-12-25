---
id: 9114
title: "Prepared path: callers take over a small function with several returns, and its numbers get no box"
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
area: ir
goal: performance
related: [9044, 9048, 9066, 9106]
---

# #9114: small functions with several returns

## Problem

Code that C compiles to (Octane's mandreel) reads an unsigned number through a helper, 734 times:
`function uint(value) { if (value >= 0) return value; return 4294967296 + value; }`. `inline-small.ts` takes over functions
of a single block only, so each call boxes its argument, and the boxes of the two hottest functions' calls are three quarters
of all boxes of the program. Taken over, `value >= 0 ? value : …` still boxes a number that a local variable holds without one
(#9066): the `if` hands the variable's value on as a value of its own.

## Implementation Plan

- Making one block of several returns is `inline-small.ts`'s own option `cfg` (`analysis/inline-cfg.ts`), which came to main while
  this was in review; the pass this issue had for it is gone.
- `inline-small.ts` counts neither a boxed constant nor the call for any other value in the arm where a number test failed:
  the size of `value + 1` for a value of unknown type is that of an addition. The caller's size budget counts both.
- `src/ir/passes/joins-in-slots.ts`, for a caller that took something over: an `if` that hands on a value in parts becomes a
  variable that both arms assign, where `split-numbers.ts` will split it. Then the number passes run once more on the caller.
- `split-numbers.ts`: the shortcut of `<` for two small integers (`js.value.try_i31_difference`, on main since) reads whole
  values. It is allowed to miss, so with both numbers at hand it is a constant miss and the
  comparison of two numbers follows. With one of them it stays: the other's test and unbox made navier-stokes 13 % slower.

Acceptance: no answer changes; the calls of `uint` make no box; the modules of the other Octane programs keep their size.

## Result

Milliseconds per run, node 22 on a shared cloud machine, least of 12 runs (mandreel: 4), in turns, before is the branch of
#9066 with #9106 and main:

| Program | Before | After |
| --- | ---: | ---: |
| `if (uint(a[i % 3]) < uint(a[1])) s++` (5 million passes) | 111, 123, 115 | 71, 68, 110 |
| mandreel, with #9030, #9036 and #9058, which are not on main yet | 1,714, 1,800 | 1,124, 1,080 |

mandreel's module grows from 19.9 to 21.3 MB, that of the first program by 1 %. Without the three other issues its reads of
typed arrays outweigh the boxes. crypto, navier-stokes, raytrace, deltablue and richards keep their modules, byte count for
byte count, and their times.

## Review

An agent with fresh context found no wrong result on either backend. Fixed after it:

- 200 calls of such helpers in a row made a function that V8 took a second and 2.2 GB to compile. A function now gets at most
  32 variables of this kind: that module is 113 kB (99 before the change, 425 without the limit) and its first run takes 2 ms.

After the merge with main: 133 to 96 ms for the first program of the table, Acorn parses itself in the same 30 ms, navier-stokes
keeps its module byte for byte.

A second review after that merge, 380 more random functions without a difference, found:

- A loop that compares without helpers was 20 % slower: the shortcut was dropped where one of the two variables stayed
  whole in the end. The choice is now repeated until it no longer changes, and that program keeps its module.
- 450 calls of such helpers in one loop take 15 s to compile, 3.6 before: `carryLocalReferenceFacts` takes time that grows
  faster than the function, and the function is twice as large now. Not changed here.

After the fixes 120 more random functions with such helpers agree with node for 44 argument pairs each (360 in all).
