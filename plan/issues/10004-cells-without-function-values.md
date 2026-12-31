---
id: 10004
title: "A small program is refused when a function reads a variable before its `let` and none is a value"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: xs
complexity: S
feasibility: medium
reasoning_effort: high
task_type: bug
area: ir
language_feature: lexical-scopes
es_edition: ES2015
goal: ir-full-coverage
related: [7354, 8477, 9417]
assignee: "ttraenkler/number-loops"
origin: "One case of tests/issue-8477.test.ts that fails on main 2e9780cee7."
---

# #10004 — cells without function values

## Problem

```js
function f(n) { if (n) { k; } let k = 1; return k; }
if (f(0) !== 1) throw 1;
```

The compiler refuses the whole program: "nondefaultable reference widening needs a separately authenticated physical
post-state". So it does on main since PR 9310 (issue 9417, 2026-12-26 11:23Z), which sees that `f` is only called and
never a value.

`k` lives in a cell, since it is read before its declaration. The last check of a module
(`src/compiler/ir-program-presentation.ts`) asks for the owner of each type that a local refers to. It learned of the
cells' types from the realm, which lists them only where the program needs a realm of its own, for function values,
objects or arrays. Before PR 9310 this program had a function value.

## Implementation Plan

- The emission records the types of its cells, as it does those of its arrays: `cellTypes` in
  `src/ir/prepared-program/program-consumer.ts`, from the owner of the cells (`nativeRefCellTypeIndices`).
- `runtimeCensus` in `src/compiler/prepared-provider-census.ts` counts them among the types with an owner, and the realm
  (`src/backend/wasmgc/program/native-realm.ts`) no longer does.
- Reused and simplified: six readers of an emission's record repeated the same check; `observationOf` has it now.

### Acceptance criteria

- `tests/issue-8477.test.ts` passes, and joins the tests that the merge queue runs, since it broke unseen.
- Other programs keep their bytes.
- Code quality: one owner for the cells' types, no exception for this shape of program.

## Result

- `tests/issue-8477.test.ts` passes, 36 cases. The example takes 5,374 bytes.
- 113 programs of all kinds of values, loops, functions and scopes, on both trees: about 30 that were refused run now and
  answer as Node does, the others have the same bytes. One more runs that ended in a trap: a `let` read early in a
  function with an `eval`.
- 13 test files about the last checks of a module, 738 cases: five fail, all on main too (`3518-program-codec-replay`,
  `7354-str2c-formatter-census`, `7837`, `test262-prepared-entry`).

## Review

A reader with fresh context found no wrong acceptance, no crash and no changed output. A cell holds a number or a value of
any type, so an owner for its type can hide no other reference. Repaired since: the size of `program-consumer.ts`, a
comment about the realm that was no longer true, a list of types that its owner did not make itself as it does for
arrays, a sentence above, and a new test case that passed before the change.

## Open

As on main, a function ends in a trap where a number parameter takes such a variable (`n = k`), where a loop's own
variable is read in its first value, and where such a variable is stored into an array of numbers.
