---
id: 10930
title: "Octane's EarleyBoyer: names that get their function behind their declaration are never undefined"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: s
complexity: S
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: variables, blocks
goal: performance
sprint: current
related: [9083, 9658, 10899]
assignee: "ttraenkler/claude-octane"
layer-budget-allow-middle:
  count: 20
  reason: "2027-01-01: the file analysis knows blocks and later assignments at the top of a file as start-up code"
---

# Octane's EarleyBoyer: names that get their function behind their declaration are never undefined

## Problem

EarleyBoyer was made from Scheme. It declares its names first and fills them in a block at the top of the file:

```js
var rewrite_nboyer;
var one_way_unify1_nboyer;
{
  rewrite_nboyer = function (term) { … };
  one_way_unify1_nboyer = function (term1, term2) { … };
}
```

The analysis of the file took such a name to be undefined for ever, as any `var` without an initializer. So each call
tested first that the function exists. Without these tests the benchmark takes 6 % less time (taken out of the WAT by
hand, 2027-01-01, Node 22).

`var f = function () { … };` was already known to hold its function for all code that runs later (#8944).

## Implementation Plan

Target structure, all in `src/ir/analysis/object-flow/`:

- `start-up.ts`: the statements of a block among the start-up statements are start-up statements too. They run once and
  in their order, because only a label could leave such a block, and a block with a label is no start-up code.
- `statements.ts` walks each of them at its own moment. The same line replaces the one in `definitions.ts` that did it for
  functions that are called where they stand.
- `source-index.ts`: `firstAssignmentAtTop` (with `isDoneAtTop`, which `ProgramFlow.runByStartUp` asks too), the first assignment that start-up code does for certain.
- `names.ts`: a name that starts as undefined has such an assignment as its first store, as a `var` with an initializer
  has its declaration. Code that can run before it still finds undefined (`Clock.isBefore`).

Acceptance criteria: EarleyBoyer faster, no other Octane benchmark slower, random programs with blocks and late
assignments have no value that the stated types do not allow.

## Result

Measured 2027-01-01 on Node 22 against main 6a6870b7d0, 16 processes in turn: EarleyBoyer −4.7 % (±0.7), in three more
runs −5.1, −4.1 and −2.6 %. The binary is 6 KB smaller. The other seven benchmarks differ by less than the noise.

Tests: `tests/issue-10930-names-stored-later.test.ts`. Beside them 750 random programs (`randomStartUpProgram` with blocks)
had no wrong type, and 36 of them answered as the engine does.

Not done: `var a; var a = 1;` keeps undefined, because the first declaration counts. And `x === false` as a comparison of references. It gave 2 to 3 %, but the runtime makes boxes for booleans of its own
in some places (property descriptors, `Boolean.prototype.valueOf`), so two equal booleans may be two objects.
