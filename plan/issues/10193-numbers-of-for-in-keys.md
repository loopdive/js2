---
id: 10193
title: "`for (const k in o) n += k.length` throws: the key of a for-in counts as a typed string"
status: done
created: 2026-12-27
completed: 2026-12-27
priority: high
feasibility: easy
reasoning_effort: low
task_type: bug
area: ir
goal: npm-library-support
related: [9109, 7377, 10181]
---

# #10193 — a number local and the key of a for-in

## Problem

```js
let n = 0;
for (const k in o) n += k.length;
```

throws in many programs, not in all: `Not supported by js2: compound assign RHS has no numeric carrier (got dynamic)`; `n = k.length` and a `let` head too
(main f4ef8f86d, WASI and standalone). from-ast holds the key as the dynamic value, so `k.length` is one, but the analysis of locals
(`sourceDynamicLocals`) said "a string", as the checker does, and gave `n` a slot of numbers. #9109 corrected the same
for the head of a for-of.

## Implementation Plan

`src/ir/dynamic/source-dynamic-locals.ts`: on the dynamic lane the head of a for-in carries the dynamic value, as that of a
for-of does. One rule for both heads, no arm added.

## Acceptance criteria

- `n += k.length`, `n = k.length`, a copy of the key and a `let` head answer as Node does.
- The for-in and for-of tests pass.

## Result

`tests/issue-10193-numbers-of-for-in-keys.test.ts`. An independent review compared about 190 cases with Node and found no
regression.
