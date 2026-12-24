---
id: 8892
title: "IR: how far a variable grows in a loop, and what a branch says about it"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: numbers
es_edition: multi
goal: performance
related: [7683, 8667, 8890, 8891]
depends_on: [8891]
assignee: "ttraenkler/claude-linear-speed"
origin: "Project lead, 2026-12-23: bring js2 on linear memory to V8's speed on the six js2 programs of the wasm.fyi benchmark"
---

# #8892 — How far a variable grows in a loop

## Problem

#8891 computes a number as an i32 where it is always an int32 or a uint32. It bounds a variable only where the loop's own
condition compares it. The LZ77 encoder writes to `out[outAt]` and moves `outAt` on by one or three in every pass of a
loop that stops at the end of the input. So `outAt` had no bound, stayed an f64, and every access tested it as an index.

```js
for (let i = 0; i < 1000; i++) n = n + BYTES[i & 63]; // n is at most 255,000
if (size < 10) h = h ^ (size * 200000000);            // size is at most 9 here
```

## Implementation Plan

| Step | Where |
|---|---|
| how much a pass changes a variable, times how many passes the loop can start | new: `analysis/loop-growth.ts` |
| what a branch's condition says about the variables that it compares, `&&`, `\|\|` and `!` included | new: `analysis/slot-tests.ts`; `slotSsaOf` marks the definitions behind the branch as `guarded` |
| the bounds of a guarded definition | `analysis/value-ranges.ts`: `letThrough`, in place of a search for the loop's condition |
| a range may have an infinite end, so "at least 0" is known of a sum before its upper bound is | `analysis/integer-range.ts`: `rangeBetween`; `safeRange` for who needs exact arithmetic |
| an index that is an integer of any size needs the comparison with the length only | `arrays/number-buffer-lowering.ts` tests `trunc(x) == x`, which every integer passes |

The passes are counted by any variable of the loop that every pass moves on by at least some step and that has a safe
range: it cannot take more steps than fit. A pass's change is found by walking from the definition at the end of the loop
back to its start. Where a sum on that way could leave the safe integers, f64 may round it, and the loop has no answer.

**Removed:** the special cases for the condition of a loop in `value-ranges.ts` (`conditionsBefore`, `guardedReads`,
`powerOf`): a loop's condition is a branch like any other.

**Acceptance:** the loops of `INTEGER_LOOPS` in the test have no f64; programs that start or stop next to a bound answer
what the JS engine answers on both backends; the tests of #7683 and #8891 pass; no unit over its budget.

## Result

TODO

## Tests

- `tests/issue-8892-loop-growth.test.ts`: the IR of seven loops, and 26 programs next to a bound on both backends.
- `tests/issue-7683.test.ts`: a counter of a loop that tests behind its body is an i32 now, and one refused example got
  a step that really leaves both int32 and uint32.
- `tests/issue-8891-integer-words.test.ts`: the index test, for an array beside the typed array.
- `tests/helpers/integer-programs.ts`: the parts that the tests of #8891 and #8892 share.
