---
id: 9049
title: "IR: a key computed from a missing element, or tested by `k < n`, still makes a typed array a general object"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: medium
horizon: s
complexity: S
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: typed-arrays
es_edition: multi
goal: performance
related: [8886, 8951, 8968, 8993]
assignee: "ttraenkler/claude-glorp"
origin: "Project lead, 2026-12-24: find out why js2 is slow on the programs of github.com/wasm-fyi/glorp, and improve it"
---

# #9049 — Keys that a test or their computation shows to be numbers

## Problem

#8993 lets a typed array stay memory of numbers if every key of a store that may be missing is NaN for no other reason.
25 of the 198 glorp programs still have an array that is a general object (2026-12-24, all compiled). In 8 of them the
key passes that rule for no program that runs, but the proof does not see it:

```js
child = next_node; next_node = next_node + 1;                       // any sum counted as a possible NaN
for (let k = start[i]; k < end[i]; k++) owners[k] = 0;              // a missing `k` is less than nothing
```

## Implementation Plan

| Step | Where |
|---|---|
| Arithmetic makes NaN of a missing or NaN operand, of two infinities, of infinity times zero, and of a remainder of infinity or by zero; any other is a number | `mayBeNaN` in `dynamic/missing-numbers.ts` |
| Behind `v`, `v < x` and `&&` of such a test, a read of `v` sees no write that stored `undefined` or NaN | `reachingWrites` in `analysis/reaching-writes.ts` |

Reused: `compoundStepOperator`, `numberCompoundBinaryOperator` and `storedValue` for `op=`, `++` and `--`, which so are the
same case as `a op b`. Removed: the flag that answered for every update.

**Acceptance:** every program answers what the JS engine does; no program of the byte-identity corpus changes; the
glorp programs stay right on both backends and get faster as a whole.

## Result

Programs with an array that stays a general object: 25 before, 17 after. Geometric mean over the 198 programs, time
divided by V8's, WasmGC, same machine, 2026-12-24: 3.7x before, 3.4x to 3.5x after (two runs). Linear memory: 4.0x before, 3.8x after.

Left for later: a key that is a parameter, and arrays passed to helper functions.
