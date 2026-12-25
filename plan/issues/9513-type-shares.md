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

## Result (2026-12-25, branch on 7d194cd966)

From `website/public/packages/*.performance.json`: proven / guessed / dynamic in
percent, once per operation and weighted by how often the examples run it. The
last column: dynamic operations that ran more than once and always saw one type.

| Package | In the source | Weighted | Always one type |
| --- | --- | --- | --- |
| acorn | 5 / 11 / 84 | 4 / 10 / 86 | 486 of 534 |
| decimal.js | 16 / 21 / 63 | 18 / 42 / 40 | 350 of 363 |
| js-yaml | 21 / 16 / 63 | 24 / 19 / 57 | 598 of 676 |
| json5 | 38 / 16 / 47 | 12 / 14 / 74 | 108 of 121 |
| markdown-it | 15 / 20 / 64 | 11 / 40 / 48 | 812 of 824 |
| papaparse | 4 / 12 / 84 | 3 / 23 / 73 | 178 of 208 |
| semver | 8 / 13 / 79 | 4 / 23 / 73 | 458 of 473 |
| tinycolor2 | 24 / 14 / 62 | 16 / 11 / 73 | 110 of 123 |
| uuid | 34 / 27 / 39 | 45 / 23 / 33 | 30 of 30 |

So the lever for these packages is guessing, above all the fields of objects: 86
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

Bytes of acorn and uuid are the same as on 7d194cd966, with and without the
report. Compile time of acorn 27 to 31 s in five runs, in which the report cannot
be told from the noise; its own analysis takes 0.4 s.
