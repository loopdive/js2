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
divided by V8's, WasmGC, same machine, 2026-12-24: 3.7x before, 3.4x to 3.6x after (three runs). Linear memory: 4.0x
before, 3.8x after.

Left for later: a key that is a parameter, and arrays passed to helper functions.

## Checks

- All 198 glorp programs give the expected result on both backends.
- 805 programs of the byte-identity corpus: no difference from the base.
- About 1,200 random programs with this arithmetic, these tests and infinite numbers agree with Node on both backends; in
  more than half of them the arrays are memory of numbers.
- The key tests that expect memory of numbers fail on the base, on WasmGC. Each guard broken on purpose fails a test.

## Review

One review by an agent with fresh context, verdict NO on correctness and quality. Fixed: an element of a table such as
`[1e999, 1]` counted as finite, so `T[0] - T[0]` passed for a number (a wrong answer); literals such as `0.5` and a
negated number counted as a possible NaN; conditions that could never decide anything; two comments and a name. Tests
that passed without the change, or with a broken guard, were rewritten. The fixes had no second review.
