---
id: 9513
title: "Say for every program how many of its types are proven, guessed and dynamic"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: feature
area: compiler, cli, website
language_feature: n/a
goal: performance
related: [9476, 9184, 9194, 9462]
origin: "Project lead, 2026-12-25: for every package a percentage of how many types can be proven statically, how many can be guessed speculatively, and how many fall back to dynamic"
---

# #9513 — How many types are proven, guessed and dynamic

## Problem

The performance report (#9476) lists slow places. It does not say how much of a
program the compiler understands, and so not how far there is to go.

## Definition

Counted is each **operation of the source that needs to know a type**:
calculations, comparisons, conditions, calls, constructions, reading, writing
and deleting a property, `for…in/of`, `switch`, template literals, spreads and
destructuring declarations. Each counts once, by its worst part, over all copies
that inlining and specialization made.

| Word | In the final IR |
| --- | --- |
| proven | no question about a type is left |
| guessed | a check leads to code for one type, beside the general code or without it |
| dynamic | the general code runs, whatever the value is |

- Not counted: what works alike for every value (`a = b`, object literals), and
  where the program itself asks for a type (`typeof a`, `a == null`, `a ?? b`).
- Not counted: an operation of which nothing is left in the final IR.
- The optimizer can split one check into two with the same condition; the two
  count as one guess.
- A property that is looked up by name is dynamic, also where a backend puts a
  cache in front of it. Those caches are built after the final IR.
- A runtime function without an entry in `type-work.ts` is general, so a new one
  can make the figure worse but never better than it is.

## Implementation Plan

| Module | Concern |
| --- | --- |
| `src/compiler/typed-operations.ts` | which nodes of a source file count, and their operands |
| `src/ir/text/type-work.ts` | what one instruction says about a type |
| `src/ir/text/type-proofs.ts` | the worst part of each operation, and what is a guess |
| `src/ir/program/expansion-places.ts` | what an instruction is legalized into keeps its place in the source |
| `src/ir/core/site-id.ts` | the place of an instruction, moved out of `nodes.ts` |
| `scripts/package-modules/observed-source.mts` | puts calls into a source that show the operands of its operations |
| `scripts/package-modules/observed-types.mts` | runs a program in Node: how often each operation runs, and whether its operands keep their type |
| `website/public/packages/type-shares.js` | the figures on the page |

Reuses the trace of the lowering (#8838), whose places now also say where a node
ends, because several nodes begin at one place. Removes: the second copy of the
source-site guard in `lowerForUpdateExpr`, the source wrapper inside
`tests/helpers/type-claims.ts` (now `scripts/lib/wrapped-source.mts`), and the
places that a compile without a source map copied into its Wasm code.

Acceptance: the shares are in the report, in `explain` and on `/packages/`; the
emitted bytes are the same as before and with or without the report; no new
module over 200 lines.

## Result (2026-12-25, branch on 552b9ba5a3)

From `website/public/packages/*.performance.json`: proven / guessed / dynamic in
percent, once per operation and weighted by how often the examples run it. The
last column: dynamic operations that ran more than once and always saw one type.

| Package | In the source | Weighted | Always one type |
| --- | --- | --- | --- |
| acorn | 5 / 12 / 83 | 4 / 11 / 85 | 480 of 528 |
| decimal.js | 16 / 23 / 61 | 18 / 43 / 39 | 330 of 345 |
| js-yaml | 21 / 18 / 61 | 24 / 18 / 58 | 591 of 674 |
| json5 | 38 / 17 / 45 | 12 / 22 / 66 | 99 of 112 |
| markdown-it | 15 / 23 / 62 | 11 / 45 / 44 | 783 of 796 |
| papaparse | 4 / 16 / 80 | 3 / 32 / 65 | 153 of 184 |
| semver | 8 / 15 / 77 | 4 / 24 / 72 | 451 of 466 |
| tinycolor2 | 24 / 15 / 61 | 16 / 13 / 71 | 101 of 114 |
| uuid | 34 / 34 / 32 | 45 / 27 / 28 | 26 of 26 |

So the lever for these packages is guessing, above all the fields of objects: 83
to 100 % of the dynamic operations that repeat would have been guessed right. The
examples are small, so a larger run can see more types.

What always saw one type is judged only where the run showed every operand:
the old value of `x += 1` too, but not `a?.b.c`, `super.x` or `f().x += 1`.

The bytes are the same, the source maps are not: more offsets have a place, and
property accesses have their own instead of that of their statement.

Before the places were kept through legalization, no property lookup had one, and
the lines of slow places in #9476 were those of the instruction before it. Stores
of numbers, strings and booleans by name (`js.object.set-primitive`) were missing
from the slow places and are now listed.

Bytes of acorn and uuid are the same as on that commit, with and without the
report. Compile time of acorn 27 to 31 s in five runs (on 7d194cd966), in which the
report cannot be told from the noise; its own analysis takes 0.4 s.
