---
id: 11000
title: "One rule instead of several for conditions, texts and struct members"
status: ready
created: 2027-01-01
updated: 2027-01-01
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: refactor
area: ir
goal: performance
depends_on: [10886]
related: [10757, 10835, 10885, 9698, 10719]
---

# #11000: One rule instead of several for conditions, texts and struct members

## Problem

The review of the three.js steps (#10835, #10885, #10886) asked where a solution is narrower than it has to be. Two places
were widened there. These are larger, and each stands in code that older issues brought in. Line counts are estimates.

| # | Today | One rule | Lines |
| --- | --- | --- | --- |
| 1 | Several readers of conditions: `conditions.ts`, `tested-values.ts`, `tested-names.ts`, `store-where-missing.ts` | One reader that gives the operand and which types pass it | about 100 fewer |
| 2 | `new (a ? A : B)` is a case of its own | `new` has a list of targets, as `SealedCall.targets` has for calls | about 50 fewer |
| 3 | `textsOfKey`, `Contexts.keyOf` and the share "all" of #9698 beside the exact texts of #10885 | Exact texts alone; audits and `guardKeys` have to follow them first | about 20 fewer |
| 4 | `nameInList` finds the names that `Object.keys` and `for in` give | They are known texts (after 3) | small |
| 5 | One late property has a slot, several go into the holder of the elements | Every late property has a slot, and one field tells their order | about 40 fewer |
| 6 | `NamedMembers` and `IndexedInstance` | One member site for a key that is not spelled | about 45 fewer |
| 7 | Several readers of constant texts in the source | One | about 20 fewer |

## Implementation Plan

One PR for each row, 1 first: it is the largest, and each kind of condition that the one reader learns then works for
types, names and missing properties at once. Each keeps the module bytes of Acorn and the Octane programs (row 5: no more
bytes), the compile time of moment, and the tests of the issues above.

## Acceptance criteria

- The modules that a row names are gone or hold the one rule, and the middle layer shrinks.
- `pnpm run check:speed` is unchanged, and so is the time of the app in #10886.
