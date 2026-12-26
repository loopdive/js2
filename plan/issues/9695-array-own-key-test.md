---
id: 9695
title: "Prepared path: hasOwnProperty of an array answers from its table"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
related: [9296, 9593, 9683]
---

# #9695: hasOwnProperty of an array answers from its table

## Problem

TypeScript asks each node list `hasOwnProperty.call(array, "pos")`. The answer took the kind tests of the receiver, a
descriptor lookup, and reads of arguments that the algorithm does not use: 350 of 12,220 ms in the profile of scan, parse and
bind (build of 2026-12-26 with all open speed changes).

## Implementation Plan

- `array-own-key-test.ts` (new): `js.object.try-array-has-own(object, key)` answers 1 or 0 for an array and a name that knows
  its hash and begins with no digit, else 2, and the general lookup follows.
- It reuses `searchByIdentity`. The comparison of two hashes moves out of `proveHashedOwnAbsence` into `unequalKeyHash`, which
  `wide-record-array-keys.ts` uses, too, in place of its own copy.
- `ownProperty` asks it only for `hasOwnProperty` with a key that is not known at compile time.
- `dynamicBuiltinFunction` keeps of the argument reads and of the ladder's test only what its algorithm uses (`stepsFor`): its
  caller has made the test already.

Acceptance: `tests/issue-9695-array-own-keys.test.ts` agrees with node on elements, holes, deleted keys, accessors, `length`,
symbols, subclasses and proxies. Code quality: one comparison of hashes, one search by identity.

## Result

TypeScript 5.9.3, scan, parse and bind, best and median of four processes per build, alternating, 2026-12-26: 616 and 629 ms
before, 601 and 617 ms after; a second run on a slower machine gave 650 and 668 against 642 and 652.

Tried and left out: `codePointAt` that reads the second code unit only behind a leading surrogate (no measurable gain).
