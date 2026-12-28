---
id: 10230
title: "The object flow misreads the function of an inner block from outside the block"
status: done
sprint: current
created: 2026-12-28
completed: 2026-12-28
priority: critical
feasibility: easy
task_type: bugfix
area: ir
goal: ir-full-coverage
depends_on: [9609]
---

# #10230: the function of an inner block, named from outside the block

```js
function block() { { function late() { return 3 } } return late() } // 3, but undefined since #9609
```

In sloppy code (Annex B.3.3) the function of a block has its name in the function around the block too. The checker reads every file
as strict code, where the name stays in the block: from outside it finds no declaration, or another one further out. The object
flow asked the checker alone, so it knew that `late()` gives nothing, and the typed body of `block` dropped the result. Methods
with such a body did that before; #9609 gave typed bodies to plain functions. `tests/issue-9912-whole-file-function.test.ts` showed it.

## Implementation Plan

- `blockFunctionNamed` (`src/shared/annexb-block-functions.ts`, on the table `annexBBlockFunctions`): the function of a block that a
  name means, unless a nearer declaration has the name. Default values of parameters and computed names stand outside the body and
  do not see its functions. `addsVar` is the condition that three places had written out.
- `symbolNamed` (`src/ir/analysis/object-flow/name-symbols.ts`): the one lookup of names in the object flow, for reads and stores.
  The declaration it finds is one that `ambiguousDeclarations` already counts as open, so no fact and no direct call rests on it.
- `Names.isDeclaredSomewhere`, which made up for the missing declaration in conditions only (#9999), goes.

Acceptance: the programs of the test answer as Node does; Acorn's code stays the same. Quality: one lookup in place of four calls of
the checker and one exception.

## Result

The test's 23 calls answer as Node does. They are three programs: without the change, the first ends in an endless recursion, as
`itself()` calls the outer function, and the second in a trap, as instances reach a function that the flow does not know of. The
first one checks that `plain` has a typed body: without enough accesses of structs the compiler makes none, and the fault is hidden.

Left open: a call of such a function from the initializer of a static field stops with "Not supported by js2", before and after.
