---
id: 10688
title: "With threads, code behind a divided loop reads zeros for what only the loop computed"
status: done
sprint: current
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: loops
es_edition: multi
goal: ir-full-coverage
depends_on: [9566]
related: [9659, 10010]
origin: "Found by random programs for the next step of the threads work, 2026-12-31"
---

# #10688 — Code behind a divided loop reads zeros

## Problem

With the option `threads` this answers 0 instead of 60000 as soon as other threads run the loop:

```js
const a = new Float64Array(n); // n is 60000, known only to the running program
for (let i = 0; i < a.length; i++) a[i] = (i * 7) % 9;
return a.length;
```

The condition of a loop runs in any case, so an earlier pass lets the code behind the loop use the length that the
condition read. `divide-loops.ts` then puts the loop into an `if`: when others have run its passes, the old loop does not
run, and nothing computes the length. The local still holds zero.

## Implementation Plan

- `loop-copies.ts`: `valuesReadOutside`, moved from `check-loop-bounds.ts`, which already asked this question to refuse.
- `loop-constants.ts`: `computationsOf`, the loop's instructions that compute such values, if running them once more
  behind the loop answers the same. The condition of the old loop ran them last, so they are as safe there. Not through
  a choice: that may stand for the read of an object that turned out to be another one.
- `divide-loops.ts`: these instructions run behind the loop. The old loop becomes a `RenamedCopy` of itself, the class
  that `loop-passes-function.ts` uses already, so that no value is computed under one name twice. If a value cannot be
  computed again, the loop stays whole.

### Acceptance

- The results of JavaScript, with helpers and without.
- Same bytes without the option `threads`.
- Code quality: one question for "who reads this behind the loop", no second way to compute a constant of a loop.

## Result

- `tests/issue-10688-values-behind-divided-loops.test.ts`: four of its six tests fail without the change.
- Random programs, with the least work for a division lowered from 40,000 to 4 instructions so that short loops are divided
  too, and two real helper threads: 43,200 calls in 3 programs with 50 functions each. Before: 1,504 wrong answers. Now: none.
- `tests/issue-9566-threads.test.ts` "a call of a function that computes" fails on main c3ff185dab too. It is about another
  loop, which main no longer divides.
- Without the option: 68 of the 805 proving programs on linear memory have the same bytes as before.

### Review

A fresh reader ran about 110 programs written for this and 72,000 calls of random ones, with and without helpers, and
found no wrong answer. Their findings, all taken:

- The first version asked for each operand again and again: a deeply nested expression took the compiler over 45 s. One
  walk now remembers what it has seen (the same program: 0.6 s).
- The first version had a second way to rename values and a second use for `ConstantsInFront`. Both are gone.
- A test for a loop that stays whole was missing.
