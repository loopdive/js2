---
id: 9419
title: "Land the open pull requests on built-ins in one merge-queue entry"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: process
area: ci
goal: dev-velocity
related: [8801, 8868]
func-budget-allow:
  # 2026-12-25: each pull request adds one or two facts to the survey. The realm read and the split fact lists moved
  # out or together (20 lines less); the rest of the growth is the sum of the contained pull requests.
  - src/ir/objects/source-plain-objects.ts::programObjects
---

# #9419: land the open pull requests on built-ins in one merge-queue entry

## Problem

The open pull requests on built-ins conflict with main or with each other, mostly in the survey of a program's objects
(`programObjects`). One at a time, each landing sends the others back for a merge.

## Implementation Plan

- Merge the heads of the pull requests, unchanged, into one branch and resolve each conflict in its merge commit.
- Acceptance: typecheck, the ratchets and every root test file the branch changes pass on the final state, and a sample
  of test262 files of the touched area loses nothing against main on the IR path.

## Result

Contains #9206, #9218, #9188, #9135, #9005, #9212, #9074 and #9245 (which contains #8991). What the merges themselves
changed, beyond a plain union of both sides:

- **`Object.defineProperties`** (#9253 with main): the realm's define of a whole map keeps main's abort for a String
  object as the target. The descriptors of a map are read through `describedBy`, which hands on their fields (#9343).
- **`Object.defineProperty` with a proxy as the descriptor** (#9343 with main): its traps are read before the define,
  also where the property is an element of a typed array or a character of a String object.
- **For-in over a string** (#9343): its plan stands with the other facts of the program's objects (`objectFacts`).
- **`Object.create` with a function as the prototype** (#9007 with #9253): one `defineProperties` for all three forms.
- **Tagged templates in the text of an `eval`** (#9123 with main): refused by name, as main left them out.
- **`programObjects`**: the realm read is a function of its own and the facts that hold are listed once.
- **A bare write of `Function`** (#9307): three rows of `tests/issue-7487-prepared-literal-function.test.ts`, which held
  the pull request in the merge queue, expected a refusal and now agree with Node.
- **A table of built-ins** (`{ Map: globalThis.Map, … }`, #9345): the test262 runner puts one with 21 entries in front of
  each test (`$262.createRealm`). #9345 answers such reads also in a program with a store under a key it does not spell,
  so many tests held all 21 built-ins with their methods: 617 KB instead of 203 KB, and two to three times the compile
  time (65 tests of the sample: 902 s of compile time instead of 467 s). In such a program the entries of a table keep
  main's abort; every other read of #9345 is answered. Afterwards sizes and times are main's.
