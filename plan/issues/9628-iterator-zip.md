---
id: 9628
title: "Iterator.zip and Iterator.zipKeyed"
status: done
completed: 2026-12-26
assignee: ttraenkler/session-failure-causes
created: 2026-12-26
updated: 2026-12-26
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: stdlib
goal: ir-full-coverage
sprint: current
related: [8361, 8371, 9257, 9509]
# 2026-12-26: written by scripts/build-realm-libraries.mjs. Main already has its 1,580 lines; this PR adds none.
loc-budget-allow:
  - src/stdlib/generated/intl-library.ts
---

# #9628 — `Iterator.zip` and `Iterator.zipKeyed`

## Problem

The realm has neither method (ES2027, joint iteration). 76 of test262's 82 files fail for it (run 51857799888, main
9899689e99, 2026-12-25).

## Implementation Plan

- A realm library in JavaScript, `src/stdlib/iterator`, as the timers and the text encoding are. It adds both members to
  `Iterator`. It uses the shared modules of Temporal and Intl (`intrinsics`, `get-option`, `define-member`).
- `records.ts` has the operations on iterators, `joint-iteration.ts` the two methods. Both methods share one row
  iterator, which goes through the realm's own `map`: that makes the helper object, with its prototype, states and
  errors. No new kind of helper object in `src/ir/program`.
- `zip` is a frequent name of a method (lodash). A `RealmLibrary` gets a `holder`: a program that does not name the
  realm's `Iterator`, in any file, does not link the library. An `Iterator` reached only through `.constructor` is missed,
  as is every key computed at run time.

Accepted when test262's files pass on the IR path, no other program changes, and the modules stay small and free of
duplicates.

## Result

79 of the 82 files pass on the IR path (before: 6). The other three need work of other lanes: both `result-is-iterator.js`
read the realm's global object as a value, and `zip/options-padding.js` calls a String's @@iterator as a value.

Sizes of `console.log([...X].join())` compiled for `standalone`: 43,470 bytes with `Iterator.from(…).map`, 65,869 with
`Iterator.zip`. With the whole shared modules it was 93,942, so `scripts/build-realm-libraries.mjs` now drops what a
library does not use of `shared/`. The texts of the other libraries are unchanged. A program that names neither
`Iterator` nor the methods links nothing new.

The review before the PR (fresh reader) found four wrong results, all fixed and tested: `zipKeyed` read missing padding
from `Array.prototype`, its rows took attributes from `Object.prototype`, and `holder` was tested per file and as a part
of longer names. `createDataProperty` and `ITERATOR` moved to `shared/intrinsics.ts`, so Intl's text changes in form.

Test: `tests/issue-9628-iterator-zip.test.ts`.
