---
id: 8993
title: "IR: a typed array indexed by a number out of another array stays a general object"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: typed-arrays
es_edition: multi
goal: performance
related: [8886, 8951, 8968]
assignee: "ttraenkler/claude-glorp"
origin: "Project lead, 2026-12-24: find out why js2 is slow on the programs of github.com/wasm-fyi/glorp, and improve it"
---

# #8993 — An index read from another array

## Problem

After #8968 the 198 js2 programs of glorp take 6.45x V8's time on WasmGC and 6.75x on linear memory (geometric mean,
2026-12-24, one 4-core cloud VM). 59 of them have a typed array that stays a general object; those take about 28x, the
other 139 about 3.5x. In about 55 of the 59 the cause is an index out of another array:

```js
const child = children[edge];          // may be `undefined`: the compiler does not know `edge` is in range
counts[child] = counts[child] + 1;     // `counts[undefined] = …` would create the property "undefined"
```

#8886 turned such a store down, and a local whose value is a key, a condition's arm or an operand of `===` with another
such number.

## Implementation Plan

A number out of memory of numbers is NaN where the element is missing. As a key the two differ: `X[NaN]` is no element
and no property of a typed array, `X[undefined]` is a property that a store creates and a later read finds. So:

| Step | Where |
|---|---|
| What the NaN in a number may be: a missing element, or NaN itself | new `dynamic/missing-numbers.ts` |
| Which writes of a local a read may see, so that `k = 0; … k = Y[i]` is asked per read | new `analysis/reaching-writes.ts` |
| The property "undefined" as a second buffer of one element, only where a store may create it and only for keys that are NaN for no other reason | new `dynamic/undefined-property.ts`, `source-number-buffers.ts` |
| A local, a conditional and a key of a store take a missing element as NaN if all their users do | `number-consumers.ts` |
| Two missing elements are equal, two NaN are not | `lowerMissingEquality` in `number-buffer-lowering.ts` |
| A parameter is a number if it takes an element read under such a key | `number-parameters.ts` |

Duplicates removed: `isReadAsNumber` beside `isConsumedAsNumber`, `mayBeMissingElement` beside the new proof,
`comparesIntegerElements` with its second walk over the operands.

**Acceptance:** every program answers what the JS engine does; no program of the byte-identity corpus changes; all 198
glorp programs stay right on both backends and get faster as a whole; the three new concerns are modules of their own and
no function budget grows.

## Result

Geometric mean over all 198 programs, time divided by V8's (lower is better), same machine, 2026-12-24:

| Backend | before | after |
|---|---|---|
| WasmGC | 6.45x | 3.7x |
| Linear memory | 6.75x | 4.0x |

Programs with an array that stays a general object: 59 before, 25 after.

Left for later: a key that is a parameter (`hasDom(node, bit)`), a key computed from a number that may be NaN, and arrays
passed to helper functions.

## Checks

- All 198 glorp programs give the expected result on both backends.
- 805 programs of the byte-identity corpus: no difference from the base.
- About 300 random programs whose arrays are memory of numbers, and some 1,300 other ones, agree with Node.
- Each proof broken on purpose fails tests of `issue-8993-missing-keys.test.ts`.

## Review

One review by an agent with fresh context, verdict NO on correctness and quality. Fixed, each with a test: NaN stored into
a typed array made from a literal, a `var` in a class static block, a stored value that is no number, and an inherited
property that no store made (also wrong before). Tests that proved nothing were rewritten, the two walks over yielded
values and the duplicate predicate folded into the shared ones, and the property's lowering taken out of `elementOf`.

Not fixed: `s = X[k] += 1` for a parameter `s` aborts, as `s = X[1] += 1` does on main; more programs reach it now. The
fixes had no second review.
