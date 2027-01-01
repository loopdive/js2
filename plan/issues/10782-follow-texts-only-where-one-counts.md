---
id: 10782
title: "Compile time: follow texts through built-ins only where one of them counts"
status: done
completed: 2026-12-31
sprint: current
created: 2026-12-31
updated: 2026-12-31
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: ci-hardening
related: [9698, 9943]
---

# #10782 — Follow texts through built-ins only where one of them counts

## Problem

#9698 (PR 10479) follows the texts `constructor` and `__proto__` through the program: `giveTexts`
(`object-flow/conversions.ts`) asks at every call of a built-in function whether it can make another text of one. Small
programs compile 6 to 7 % slower since then, and a round of the merge queue compiles many of them. Nearly none has such a
text.

## Implementation Plan

- `LeadingKeys.hasApart`: whether any of the keys counts apart from a key that the program does not spell. If not, no
  text has a type that something can lose, and `giveTexts` has nothing to do.
- It reads the same fact as `canBe`. Code that was walked before the program's first such text is walked again then, so
  that what a built-in got earlier counts.
- Code quality: `apart` and `hasApart` share one condition (`#isApart`). No answers kept per path: with the first question
  the function does not show in a profile any more.
- Done when small programs compile as fast as before #9698, with the same verdicts, and every test on followed texts passes.

## Result

CPU time for 39 small test262 programs after 24 others to warm up, one worker for each build at the same time, Node 25,
2026-12-31: main 62193f307c 111.3 s, with this change 103.9 s (6.6 % less). The verdicts of all 61 are the same.

`tests/issue-9698-leading-texts.test.ts` has two more rows, where a built-in gets its object before the text is in the
program. Both fail where `hasApart` keeps its first answer. A review with fresh context compared the change with an
always true `hasApart`, which is the old behaviour, in 2,856 cases and found no difference.

Not changed, and the same on main: a `toJSON` that an instance inherits can give a text that is not followed, as in
`class K { toJSON() { return "constructor"; } }` with `JSON.stringify(new K()).slice(1, -1)` as the key.
