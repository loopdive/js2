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

**Removed:** the special cases for the condition of a loop in `value-ranges.ts` (`conditionsBefore`, `guardedReads`): a
loop's condition is a branch like any other. Where two ways join, a variable keeps the tests that both have in common.

**Acceptance:** the loops of `INTEGER_LOOPS` in the test have no f64; programs that start or stop next to a bound answer
what the JS engine answers on both backends; the tests of #7683 and #8891 pass; no unit over its budget.

## Result

Measured on 2026-12-24 on a shared 4-core cloud machine, linear memory backend, each program's best of several runs next
to V8 running the same JavaScript. The machine is noisy, so two runs of the whole comparison are given.

| Program | with #8891 | with #8890 | with this change |
|---|---|---|---|
| lz77-codec | 4.9x and 6.0x V8's time | 3.8x and 3.2x | 1.3x and 1.6x |

The other five wasm.fyi programs stay within the noise. The LZ77 module goes from 31,182 to 30,973 bytes. Compile times
equal those of main, also for 3,000 sums in a row, 2,000 tests of one variable and 300 loops in one function.

Not covered: a loop whose bound or step comes from a typed array read without `| 0` (the read may be `undefined`), and
the ranges of parameters and results of functions.

## Tests

- `tests/issue-8892-loop-growth.test.ts`: the IR of 17 loops, and on both backends 32 programs next to a bound and four
  that are thousands of steps long or use each value twice.
- `tests/issue-7683.test.ts`: a counter of a loop that tests behind its body is an i32 now, and one refused example got
  a step that really leaves both int32 and uint32.
- `tests/issue-8891-integer-words.test.ts`: the index test, for an array beside the typed array.
- `tests/fixtures/ir-text/loop.js` (#8838): the counter of its loop is known to be an integer, so the test for that is gone.
- `tests/helpers/integer-programs.ts`: the parts that the tests of #8891 and #8892 share.

## Review (2026-12-24)

An agent with fresh context reviewed the first version. It found no wrong result in about 95 programs of its own and 270
random ones.

| Finding | Outcome |
|---|---|
| A counter that the loop's body tests again became an f64: where the two ways of the `if` joined, the loop's condition was forgotten too | Fixed: `sharedDef`, with four loops in the test |
| Compile time doubled with every `const b = a + a` in a loop, and 10,000 sums in a row used up the stack | Fixed: each value is asked once, and the depth has a limit |
| 2,000 tests of one variable in a row took 9 s to compile | Fixed: a guarded definition has a range of its own, like a merge |
| Compile time doubled with every `const d = c && c` | Fixed: each condition is asked once |
| 20 of 32 deliberate mistakes in the new code made no test fail | Ten more programs and eight more loops |
| Dead branches in the walk, siblings in two places, a misleading name, stale comments, a function without a view of its slots lost the narrowed ranges of globals | Fixed as proposed |

The second round, on the fixes, found no wrong result in 21 programs aimed at the join and 98 random ones. It asked for a
test of the number of rounds (added), a name for a definition without tests (`SlotValue`) and two comments.
