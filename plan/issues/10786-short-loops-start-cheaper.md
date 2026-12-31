---
id: 10786
title: "Octane's Crypto: the copy of a loop for its usual turns goes past the loop where it ends, and converts less in front"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: s
complexity: S
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: loops, arrays
goal: performance
sprint: current
related: [9313, 9479, 9412, 10748]
assignee: "ttraenkler/claude-octane"
layer-budget-allow-middle:
  count: 68
  reason: "2026-12-31: a second way out of the copy of a loop and the place where an index starts are new behaviour of two passes; the shared walk over loops is folded, nothing else in them is spare; the last 6 lines let the analyses of one compile share what they found to run"
---

# Octane's Crypto: the copy of a loop for its usual turns goes past the loop where it ends, and converts less in front

## Problem

Crypto takes 3.4 ms per run, V8 2.3 ms (2026-12-31, main 8710e3ec78). Two thirds of it are `am3`, which one run calls
66,391 times for 744,231 turns: 11 on average, and one turn alone in a third of the calls. The loop itself, written by hand
as short as it can be, gained nothing. A third of the function's time is spent in front of the loop and behind it:

- `i` and `j` are converted to an index for the loop behind the copy, at the start of the function and again behind the copy,
  although that loop makes no turn.
- The loop behind the copy then asks the condition again, only to find that it is over.
- The test that the carry is an int32 used `i32.trunc_sat_f64_s`, which rounds, converts back and compares on its own.

## Implementation Plan

- `passes/usual-turns.ts`: where the condition ends the copy, it writes back what the condition wrote and leaves past the loop.
  `UsualTurns.finishes` says where that is right: the condition stores nothing, and no code behind the loop reads a value
  computed inside. `CopyLabels` names the two ways out.
- `passes/convert-indexes.ts`: the i64 of a variable is made in front of the outermost loop that reads it, not at each write
  outside of it. `indexLoopsOf` finds the loops. A `for`-`of` loop counts as one now, too: a counter that it moves gets an
  index as in the other loops.
- `analysis/index-variables.ts`: a test for the same bits says as much of a conversion as `==`, so the cheap conversion of
  #9313 serves the carry as well. (Main got the same with #10720, whose form of it stays.)
- Quality: no second pass over the loop, no flag beside `finishes`.
- Acceptance: Crypto gets faster, no other Octane program slower; every variable read behind the loop has the value that the
  JS engine gives it.

## Result

Median of the least time per run of 24 processes, in turns with main, on the same box (2026-12-31): Crypto 3.44 ms on main,
3.08 ms here.

Main (50 commits later, with the cheaper number arrays of #10764) and this branch on top of it, 24 processes each: Crypto 3.43
and 3.09 ms, NavierStokes (12 processes) 3.13 and 2.94 ms, Box2D 6.15 and 6.14 ms.

Tried without gain, and left out: one ToInt32 for `x & 0x3fff` and `x >> 14` together (3.15 ms), the count of turns as an i32,
the exact index by `i32.trunc_sat_f64_s`, which was 0.7 ms slower.

V8 remains at 2.3 ms. What is left is spread: a sixth of the time is `montReduce`, whose constants `BI_DM` and `BI_DV` are
variables of unknown kind, and a call passes its integers as f64.

## Also here: an answer about dynamic code is found once

Since PR 10503 the compiler's own `eval` at the start of a program no longer counts as code that runs a text. So each of the
three analyses of a test262 file first left the harness's `eval` functions out, and found each time that they run.
`GivenUp`, which the analyses of a compile share, now remembers such functions by file and text (`dynamicCodeThatRuns`).
The answer holds for analyses of one kind only: in a file taken alone, anybody may call `sc_jsNew` of EarleyBoyer, in the
whole program nobody does. With one answer for both, EarleyBoyer lost its structs. So the second analysis of the file alone
saves its first try, and the one of the whole program still makes it.

CPU time with the options of the test262 run, two rounds side by side (2026-12-31), before and after: `call/name.js` 21.2/22.0 and
20.0/20.7 s, `10.6-7-1.js` 12.9/13.5 and 12.7/13.0 s, `Promise/name.js` 12.7/13.0 and 12.5/12.5 s. EarleyBoyer keeps its bytes.
