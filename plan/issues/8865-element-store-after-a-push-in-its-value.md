---
id: 8865
title: "A push in the value of an element store no longer loses the store"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
sprint: current
goal: ir-full-coverage
assignee: ttraenkler/review-thread
related: [2134, 8369, 8382, 8394, 8537]
---

# A push in the value of an element store no longer loses the store

## Problem

A silent wrong answer on main since PR 8464 (merge 150b81f6e0, 2026-12-23), found by the review of the open PRs:

```js
function f(c) {
  const a = [];
  a.push(0); a.push(1); a.push(2); a.push(3);
  a[0] = c > 2 ? a.push(5) : 0;
  return a[0] * 1;
}
f(3); // 5 in Node, 0 on main 837d79f823
```

`+=` and a store in a loop lose their value in the same way.

`vec.set` puts the data array of its vector on the stack, then evaluates the index and the value. A push that grows the
vector gives it a new data array, and the store goes into the old one. The scheduler, its independent check and the
stackifier for nested blocks all took "operands run before their consumer" for granted. PR 8464 lays out more arrays as
number vectors, which made the case reachable.

## Implementation Plan

- `canRunInside` in `src/ir/analysis/effects.ts` states the exception once: an operand that writes must not be evaluated
  inside of `vec.get` or `vec.set`. The scheduler (`lower-generic.ts`), `verifyEmissionSchedule` and
  `nested-stackification.ts` ask it. Such an operand is evaluated before the access.
- The change is commit 7b348d1730 of PR 8683 (issue 8537), brought to main alone because main answers wrongly today. The
  one conflict, in the scheduler's loop, keeps main's order of questions: the walk over the tree comes last.
- Quality: one rule for the three places, no second copy.

## Result

- The programs above answer as Node does on the Prepared path. Three of the four new rows in
  `tests/issue-8369-number-vectors.test.ts` are red on main 837d79f823; the fourth pins an index that pushes. One new test in
  `tests/issue-2134.test.ts` covers the check itself.
- 805 proving programs (`scripts/prepared-byte-identity.mts`): the same bytes as main 837d79f823. A store or read whose index
  or value calls a helper that writes, such as `%`, gets one more local (4 bytes in the review's example). Its loop of 40
  million stores took the same time before and after (best of 14 runs, 576 ms on both).
- 240 random programs with pushes in values and indices against Node 25: 177 agree, 63 are refused, none is wrong.
- Adversarial review with fresh context: met. Another 460 random programs, none wrong (19 wrong on main). Its remarks on two
  comments are taken in.
