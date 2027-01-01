---
id: 10986
title: "Octane's DeltaBlue: a uint32 that only makes an index goes to the array as its word"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: medium
horizon: s
complexity: S
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: arrays, loops
goal: performance
sprint: current
related: [8891, 8964, 10573, 10837]
assignee: "ttraenkler/claude-octane"
layer-budget-allow-middle:
  count: 65
  reason: "2027-01-01: one analysis that finds the index tests of uint32 numbers, and the two places where the pass uses it"
---

# Octane's DeltaBlue: a uint32 that only makes an index goes to the array as its word

## Problem

The counter of `for (let i = 0; i < this.size(); i++) this.at(i)` is a uint32, because a length can be one. The read of the
element converted it with `i32.trunc_sat_f64_s`, which saturates past int32. So the program chose between the word and
2147483647, compared the choice with the word, and then compared it with the length.

## Implementation Plan

Measured on main 9bd2938aa5 (2027-01-01) with Octane's DeltaBlue, by changing the WebAssembly text by hand:

| change | time |
| --- | --- |
| `Plan.execute` written by hand as well as possible | -11 to -12 % |
| no choice and no second comparison in all 12 places | -3.8 to -4.7 % |
| one shared instance for undefined | -1.3 ± 1.0 %, not done |
| no slow arms in `Plan.execute` | -0.8 ± 0.3 %, not done |

The word of a number past int32 has the high bit, and `word < length` (unsigned) fails for it, because no length has that
bit. So where a conversion only makes an index, the word can take its place.

- `src/ir/analysis/unsigned-indexes.ts` finds those conversions. It asks `indexConversionsOf` (#8964), which knows already
  which conversions only make an index, and `indexTestOf` for the tests. No new proof is needed.
- `src/ir/passes/narrow-integers.ts` gives such a conversion the word. The test that the conversion is exact becomes
  `word >= 0`, and `exact & word < length` becomes `word < length`.
- `WordValues.canSaturate` says when a conversion can saturate. `convertWord` asked for that itself before.

Acceptance: the loops of a list have no choice in the IR, all places with and without the high bit answer as in the
JS engine on both backends, and no other Octane program gets slower.

## Result

- DeltaBlue, three runs of 8 to 10 pairs of processes (Node 22): the median of the pairs is -3.0, -2.9 and -4.6 %. The
  first run had a spread of 0.5 %, the other two of about 10 %.
- The other seven Octane programs: -1.7 to +3.0 % at the median. Richards, Crypto and Box2D were above zero, so they ran again
  with 10 pairs: +0.6, +0.8 and -1.1 %, within the spread. Richards, Crypto and
  Box2D change in two to four functions each, two of which are the frame around the program. All modules get smaller, by 86 to
  277 bytes.
- `tests/issue-10986-unsigned-indexes.test.ts`: the IR of two loops (red on main), and eleven programs with places up to
  4294967295 on both backends.
- The test of an `if` that is computed as a word gets a renamed condition now. Random program 3 in
  `tests/issue-10720-arrays-of-int32s.test.ts` fails without that.

What is left of the 11 to 12 %: the second test of the same index, and the test for a second array at each length. Both
need a proof that the array does not change between the test of the loop and the read.
