---
id: 9807
title: "Final passes skip functions that hold nothing for them"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: codegen
goal: performance
parent: 9375
related: [9375, 9783, 9188, 8538]
assignee: "ttraenkler/claude-incremental-rebuild"
---

# #9807 — Final passes skip functions that hold nothing for them

A child of [9375](9375-rebuild-only-what-changed.md), step 2. Builds on #9783.

## Problem

About 50 passes run over the finished neutral Wasm code. Most look for something rare, for example a call of one helper,
and each walks every function to find it. For Acorn that is 335,560 instructions in 2,571 functions, per pass.

## Implementation Plan

- New module `src/wasm/physical/body-contents.ts`: which operations a body has, which functions it calls and which it
  takes as values. It is worked out once and kept beside the body (`WeakMap`). Since #9783 a body that no pass changed
  stays the same object, so one answer serves all passes, and later the next build too.
- `callersOf(mod, targets)` and `holdersOf(mod, targets)` compare resolved function indices, like `directCallMatcher`.
- A pass asks first and leaves a function alone that cannot hold what it looks for. The answer only skips work: what is
  done to the other functions does not change.
- The passes' own walks for the same question (`let possible = false; walk…`) go away.
- With the checks of `prepared-validation.ts` on (tests, CI) the contents are worked out again at each question, and code
  that changed in place since the last one is an error.

### Acceptance

- The 805 programs of `scripts/prepared-byte-identity.mts` and Acorn have the same bytes as before.
- The final passes are faster in a fresh build too.
- Code quality: one module answers the question; no pass has a prescan of its own for calls of a function.

## Result

2026-12-26, against the head of #9783 and #9794 (`59378c10d`):

- 805 of 805 programs give the same output, and the code of Acorn behind the final passes is the same.
- The final passes alone, on the captured neutral code of Acorn, both versions side by side, three runs each: 5.5, 5.8 and
  6.0 s before, 4.5, 4.7 and 5.4 s after.
- `groupGuardedFieldMisses` filled in the bodies of shared hits after they were part of a function, so an answer from
  before would be out of date. It makes new bodies now; a test asks before and after.
  It looks at every function at its end, since main folds calls of the guards between the two halves (#9806).
- Repeated on main `108535604`: 805 of 805 programs and Acorn identical, related tests fail only where main fails.

### Why no answers per pass

The first plan was to keep, for each pass, the changed body together with all facts it was made from. A fact that is
forgotten there gives wrong code, and most passes number new helper functions as they go, so the numbers would be part of
the facts. No pass takes more than 0.7 s, so each one would gain little for that risk.

### Not covered

- `carryLocalReferenceFacts` (0.7 s) looks at every function; it is worked on elsewhere.
- Passes that ask for a field of one type (`record.get` of a closure's bag) still walk: nearly every function has one.
- `observeCalls` in `receiver-helper-sites.ts` reads the list of call sites that the receiver layout has made already.
