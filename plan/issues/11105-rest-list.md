---
id: 11105
title: Forward single-use rest parameters to apply
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
horizon: s
feasibility: high
task_type: performance
area: ir
goal: performance
related: [8383, 9364]
assignee: ttraenkler/codex-astra-rest-list
---

## Requirements

A wrapper that passes its rest parameter only to one apply call need
not make an array, define each index and read all the elements back.
Extend the single-use proof in src/ir/program for forwarded arguments.
Check the method's identity after lookup. Forward just the tail, even
when fewer arguments were supplied than there are fixed parameters.
Keep the argument limit and the order of errors. A replacement method
must get an ordinary array. Preserve sharing when a loop or any other
read might observe the same array twice.

## Implementation Plan

Use the single-use analysis for the arguments object to recognise a
rest parameter passed to apply. A method lookup can have side effects.
Keep the identity check at the call and create an ordinary array if
the method changed. Reuse the entry vector for a full list or take
its tail from the offset recorded at entry. Neither the spelling of
the parameter nor the number of fixed arguments determines eligibility.

Require a single use outside loops. An additional use could observe
identity or mutations. Check callability first and then apply the same
length limit as the array-like path. A bound argument could previously
push a forwarded arguments object over the limit without an error.

## Verification

The apply suite compares strict and sloppy calls, arrow functions,
proxies, replaced methods and shorter lists than the fixed prefix.
The generated calls show that two single uses qualify while a loop and
a repeated read do not. With a bound argument and 120,000 more values,
the full lists throw RangeError, skipping one argument succeeds and
a non-callable target throws TypeError. All seven apply tests passed.

Of 132 checks in eight files, the only failure was the existing RegExp
receiver test from issue 9204. It also failed on the unchanged parent.
The failing input produced identical 182,908-byte modules before and
after this change and before the preceding compaction change.

Three wrappers in the full formatter received 2,109,114 calls on the
second pass. A separate instrumented build counted 2,109,114 rest arrays
and 2,114,554 elements before the change, no arrays after it. The timed
builds used no counters or training. Each revision produced all three
outputs from a single preparation. The 16 rounds rotated and reversed
the order of fresh processes. Each result matched in both passes.

| Output | Second pass before, ms | After, ms | Median paired change | Faster pairs |
| --- | ---: | ---: | ---: | ---: |
| Native | 959 | 773 | -19.23% | 16/16 |
| Linear | 1205 | 948 | -21.04% | 16/16 |
| GC | 1490.5 | 1334.5 | -9.52% | 16/16 |

In a second program, the cases with a fixed prefix, no prefix and an
occasional custom method each improved in all 16 pairs on every target.
A wrapper reusing the list twice in the same program stayed at 17 ms
on native and rose from 25 to 27.5 ms on linear memory and from 24
to 26 ms on GC. Its two calls remain ineligible.
Compiled in isolation, the repeated-use control produced byte-identical
outputs on all three targets. In eight alternating build pairs per
target for the mixed program, each median build time changed by at
most three milliseconds. These were separate builds for timing only.
