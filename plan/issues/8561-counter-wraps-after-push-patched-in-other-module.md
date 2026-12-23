---
id: 8561
title: "A counter can still wrap if another module patches push to set a huge length"
status: ready
sprint: Backlog
created: 2026-12-22
updated: 2026-12-22
priority: low
horizon: s
feasibility: medium
task_type: bugfix
area: ir
goal: correctness
related: [3760, 8560]
---

# A counter can still wrap if another module patches push to set a huge length

## Problem

The third review of #3760 found this limit. That issue keeps the counter of a loop over a local array in an `i32` without a check, if the array
is only read and pushed to (`isFilledArray` in `src/ir/analysis/loop-counter.ts`). The proof does not hold if the program
puts its own `push`, or a getter for an index, on `Array.prototype` or `Object.prototype`, because that gets the array as
`this`. It is refused where the same file does so. It is not refused if another module does:

```js
// patch.mjs
Array.prototype.push = function (v) { this.length = 3000000000; return 0; };
// bench.mjs, imports patch.mjs
const a = [1, 2]; a.push(3);
for (let i = 0; i < a.length; i += 1000000000) { … }          // the counter wraps past 2^31
```

On Prepared the result is -10550 instead of 8403. The answer was the same before #3760. The ordinary and the legacy path
ignore such a `push` (#8560), so they get there only once that is fixed.

## Implementation Plan

Ask for the whole program instead of the one file. `arrayPrototypesArePristine(sourceFiles, …)`, which the number vectors of
#8369 use, answers this for all files; the question has to reach `isFilledArray` without a new parameter on every caller.
Done when the program above gives 8403 on Prepared, with a test of two modules.
