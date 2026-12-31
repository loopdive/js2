---
id: 10700
title: "The object flow follows `concat` once for each array that a value can be, and webpack never gets through its analysis"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: npm-library-support
related: [8869, 10692, 10693]
---

# One call for many arrays

## Problem

webpack parses since #10693, but its first analysis ran for over 18 minutes before it was stopped (2026-12-31, 4 cores).
The time goes into one file, `schemas/WebpackOptions.check.js`, which a schema compiler generates: hundreds of functions
that check a part of the options and collect what is wrong with `c = c === null ? f.errors : c.concat(f.errors)`.

Each `concat` makes an array of its own, so `c` can be any of about a thousand arrays, and `f.errors` any of up to 545.
`callMethod` called `concat` once for each type of `c`, and each call went through all elements of all arrays in the
argument again: up to 30 ms, over 4,000 times for one place in the source. All these calls make the same array.

## Implementation Plan

- `Code.canShareCall` in `objects.ts`: a function says for an object whether one call on it and others tells no less than
  a call on each.
- `callMethod` in `program-flow.ts` collects the objects for which a function says so, and calls it once on all of them.
- `built-ins.ts` says so for `Array.prototype.concat` on an array whose constructor the program has not changed. It only
  reads what it runs on, and its one result joins what all receivers hold. Methods that write, such as `push` and `sort`,
  are not shared: one call would put what one array holds into the others.

## Acceptance criteria

- webpack's first analysis ends.
- The types stay the same: the 805 programs of the byte comparison show no change.
- Quality: no array method is named in `program-flow.ts`.

## Result

webpack's first analysis ends: the whole compile was past it after 150 s, where it had not ended after 18 minutes (runs
of 2026-12-31, 4 cores, with the changes of #10692 and #10693). The compile then ran out of memory at 9 GB after
14.5 minutes, while it lowered the program, so webpack as a whole still does not compile. `list.concat(list)` over 600
arrays takes 0.17 s instead of 28.9 s. The 805 programs keep their bytes.

A shared call counts as one against the limit of the analysis (`CallLimit`), however many arrays it runs on.

A review with fresh context compared 33 written and 2,500 random programs with the base. It found that a separate call
could change an array that had already been chosen for sharing, so the shared calls now run first, and that the third test
proved nothing, which it now does.

`tests/issue-10700-one-call-for-many-arrays.test.ts`: the elements of 60 arrays, the number of calls (fails before the
change), and an array with a class of its own.
