---
id: 10940
title: '`"a" === x` is as fast as `x === "a"`'
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: performance
area: ir
goal: performance
related: [10771, 10808]
---

# #10940 — A literal on the left of an equality

## Problem

On both backends the equality of a value of any kind with a text of one character tests its one unit, and with a longer
text its length first (#10168, `src/backend/wasmgc/program/literal-string-equality.ts`). That step looks for the literal on
the right. With `"a" === x` it finds none, and the program calls the general comparison of two values. Minifiers and some authors put the literal first: the json program of
"Are We Fast Yet" does so for every character (`while (" " === this.current || "\t" === this.current …)`).

## Implementation Plan

- `tryLowerDynamicEq` (`src/ir/from-ast.ts`) is the one place that makes the equality of two carriers. It gives them in turned
  order where the left one is a string literal. Both operands have been computed by then, a literal converts nothing, and
  equality is symmetric, so nothing that the program can see changes order.
- No new module, no new arm: the two backends stay as they are. The function gets no longer.
- Done when both spellings compile to the same number of instructions for `===`, `!==`, `==` and `!=`, and answer as in the
  JS engine for values of every kind.

## Result

`tests/issue-10940-literals-on-the-left.test.ts` (10 rows). The rows that compare the size for `===` and `!==` fail without the
change.

json of "Are We Fast Yet" in Node 25, second of two runs, 2027-01-01, best of three:

| program | before | after | V8 |
| --- | --- | --- | --- |
| classes written as plain declarations, on main 7455e17370 | 559 ms | 514 ms | |
| as bundled, on #10771, #10808 and #10941 | 150 ms | 102 ms | 64 ms |
