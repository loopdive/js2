---
id: 9601
title: "A loop whose list is made by a function with the head's name, and jest's stand-in for the file system"
status: in-progress
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
goal: npm-library-support
sprint: current
related: [9111, 7013]
---

# #9601 — a loop's list that binds the head's name itself

## Problem

`for (const key of keys.filter((key) => wanted(key)))` is refused on the IR path: "the right-hand side of a loop uses the
name its head declares". The `key` of the arrow function is its own parameter, not the head's uninitialized name. Two
tests of jest's `Replaceable` fail with it (measured 2026-12-25, main 52fd9a9e8 with PRs 9322, 9316 and 9407).

Six tests of jest's `queueRunner` fail for the suite's own setup: the generated stand-in for `graceful-fs` reads
`node:fs` while it loads, which a standalone program does not have, though none of the six touches a file.

## Implementation Plan

- `src/ir/bindings/for-head-lexical.ts`: `forHeadShadowNames` finds the reads of the head's names by their text. It
  passes over one whose declaration lies inside the right-hand side. The declaration comes from the lookup
  `namesForHeadTdz` has, which becomes one helper for both.
- `tests/dogfood/setup-jest-upstream-suite.mjs`: the stand-in reads `node:fs` when it is called. A test that does touch a
  file still fails, by that call.

Quality: no second walk of the right-hand side and no scope analysis of its own; the oracle answers.

Acceptance criteria: the cases of `tests/issue-9601-loop-list-names.test.ts` answer as Node does, a read of the head's
own name still throws, and the tests of #9111 and the loop heads pass.

## State 2026-12-25 (paused, no pull request yet)

Both parts are done on the branch `claude/npm-loop-list-names`. Left from the review with fresh context, before the pull
request:

1. In a sloppy script a function in a block also makes a `var` of its name (Annex B), which the oracle does not know. In
   `for (const f of [3].map((f) => f + 1).filter(function () { { function f() { return true; } } return f(); }))` the last
   `f` therefore counts as the head's, and the program throws a ReferenceError where Node answers 4. Before this change it
   was refused by name. Without a second binding it already threw on main. `src/shared/annexb-block-functions.ts` has the
   analysis (`annexBDeclaringRange`, `enclosingVarScope`): resolve such a name, or refuse it.
2. Tests to add: a block, a catch clause and a nested loop as the inner binding, beside a real read of the head's name;
   `{ k }`; a class and a function expression named like the head; a write of the head's name, which stays refused.
