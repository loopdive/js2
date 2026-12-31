---
id: 10755
title: "Numbers with few decimals become text without the general algorithm"
status: done
sprint: current
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: runtime
language_feature: numbers, json
goal: performance
related: [1537, 9239]
origin: "Found while measuring JSON.stringify against V8 (project lead: overtake V8)."
---

# #10755 — The text of a number with few decimals

## Problem

`String(12.25)` took 134 ns (WasmGC, 2026-12-31, main 127e9df588; V8 60). The text of a fraction
always took the general search for the shortest digits (Ryū, 128-bit products), a scratch buffer of 256 code units per
number, and a detour of the digits through a second place in that buffer. Prices, percentages and coordinates have few
decimals.

## Implementation Plan

1. `number-short-decimals.ts`: for a fraction below 10^9, find the least k up to 6 for which
   `nearest(x * 10^k) / 10^k` is `x`. The integer has at most 15 digits. Both operands of the division are exact, so it is
   rounded once, as reading the text is: the text reads as `x`. No two decimals of at most 15 digits are the same double,
   so no shorter text does. It stands before the general algorithm in `number-ryu-digits.ts`, so every text of a number
   gains from it.
2. `number-ryu-to-buffer.ts` is written anew: one loop writes the digits from the last to the first at their places, for
   all four forms of §6.1.6.1.20, instead of a scratch area and a loop for each form. The buffer holds the longest text
   (25 code units).

## Acceptance criteria

- The same text as node for every number.
- A fraction with few decimals is at least twice as fast, one with 17 digits no slower.
- Quality: the module that writes the digits gets shorter, and no second place decides how a number is written.

## Result

µs for 200 numbers, best of 400, 2026-12-31, Node 25, the parent commit against this change (WasmGC / linear / V8):

| | before | after | V8 |
| --- | ---: | ---: | ---: |
| `String(x)`, two decimals | 26.8 / 23.1 | 9.5 to 10.3 / 9.5 to 10.2 | 12.1 |
| `String(x)`, 17 digits | 27.7 / 24.0 | 23.7 to 24.8 / 24.5 to 25.2 | 6.4 |
| `JSON.stringify`, two decimals | 30.9 / 28.1 | 13.9 / 13.0 | 6.2 |
| `JSON.stringify`, 17 digits | 35.2 / 29.5 | 31.5 to 32.2 / 30.3 | 7.2 |

On linear memory a number with 17 digits costs 2 to 5 % more, because the short way is tried first. V8 keeps the texts
of numbers in a cache, so its figures for `String(x)` are partly those of the cache.

- The review compared 5.7 million numbers with node, all decades with 1 to 17 digits and their neighbours: no difference.
- Octane and Acorn: no change. The module with the formatter gets 0.2 to 0.3 % smaller.
- `number-ryu-to-buffer.ts` has 211 lines instead of 574.
- A test of the formatter alone passes negative numbers beside the sign flag. The new loop did not end for them; it takes
  the absolute value now. The compiler never passes one.
