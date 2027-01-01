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
  count: 25
  reason: "2027-01-01: three rules for the conversions and the index tests of numbers with a word"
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

Three rules in `src/ir/passes/narrow-integers.ts` say that for every number with a word, int32 or uint32. They take what
the analyses answer already (`indexConversionsOf`, `indexTestOf`, `testedConversion`), and need no new one:

- A conversion that only makes an index (#8964) is the word.
- `exact(x) & i32(x) < length` is its second test.
- `exact(x)` alone is `word >= 0`, where the word may be past int32.

`WordValues.canSaturate` says when a conversion can saturate. `convertWord` asked for that itself before.

A first version had a module of its own that collected these tests for uint32 numbers only. The review on abstract rules
replaced it.

Acceptance: the loops of a list have no choice in the IR, all places with and without the high bit answer as in the
JS engine on both backends, and no other Octane program gets slower.

## Result

- DeltaBlue: -5.4 % at the median of 8 pairs of processes (Node 22), with a spread of about 14 %. The first version, which
  has the same effect there, gave -3.0, -2.9 and -4.6 % in three runs, the first with a spread of 0.5 %. So about 3 %.
- The other seven Octane programs: -4.5 to +1.6 % at the median of 6 pairs, all within the spread of the runs. All modules get
  smaller, by 251 to 478 bytes.
- `tests/issue-10986-unsigned-indexes.test.ts`: the IR of two loops and of a test that stands alone, and eleven programs with places up to
  4294967295 on both backends.
- The test of an `if` that is computed as a word gets a renamed condition now. Random program 3 in
  `tests/issue-10720-arrays-of-int32s.test.ts` fails without that.

What is left of the 11 to 12 %: the second test of the same index, and the test for a second array at each length. Both
need a proof that the array does not change between the test of the loop and the read.
